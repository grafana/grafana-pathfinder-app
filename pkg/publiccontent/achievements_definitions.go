package publiccontent

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend/log"

	"github.com/grafana/grafana-pathfinder-app/pkg/achievements"
)

// The CDN holds one definitions file per format version; a build reads only its own.
const (
	achievementsCDNBase    = "https://interactive-learning.grafana.net/"
	achievementsDevCDNBase = "https://interactive-learning.grafana-dev.net/"
	achievementsArtPath    = "achievements/art/"

	definitionsFetchTimeout    = 5 * time.Second
	definitionsRevalidateAfter = 10 * time.Minute
	definitionsBackoffMin      = time.Minute
	definitionsBackoffMax      = 10 * time.Minute
	definitionsColdStartWait   = 2 * time.Second

	msgDefinitionsRefreshRejected = "achievements definitions refresh rejected"
)

// definitionsProvider returns nil and a retry delay when no definitions are loaded.
type definitionsProvider interface {
	Snapshot(ctx context.Context) (*achievements.Snapshot, string, time.Duration)
}

// definitionsSource never replaces its last good copy with a failed or
// unreadable fetch. Once a copy is loaded it also rejects, as a failed refresh
// that backs off, a bundle that still carries a definition, registry action or
// Echo source the copy evaluates but cannot read, or one with no evaluable
// definition. An entry the bundle leaves out is a deliberate removal and swaps in.
type definitionsSource struct {
	url           string
	artBase       string
	client        *http.Client
	now           func() time.Time
	coldStartWait time.Duration
	logger        log.Logger

	current atomic.Pointer[achievements.Snapshot]

	mu        sync.Mutex
	etag      string
	checkedAt time.Time
	retryAt   time.Time
	failures  int
	flight    chan struct{}
}

// Process-wide is safe here: definitions are public and the same for every caller.
var processDefinitions = sync.OnceValues(func() (*cdnDefinitions, error) {
	return newCDNDefinitions(achievementsCDNBase, achievementsDevCDNBase, &processInstanceHost, allowedPackageRepositoryHosts, &http.Client{})
})

// cdnDefinitions serves the dev CDN only to a recorded grafana-dev.net host; any other or unknown host gets prod.
type cdnDefinitions struct {
	prod, dev *definitionsSource
	host      *instanceHost
}

func newCDNDefinitions(prodBase, devBase string, host *instanceHost, allowedHosts map[string]struct{}, client *http.Client) (*cdnDefinitions, error) {
	prod, err := newDefinitionsSource(prodBase, achievements.DefinitionsPath, allowedHosts, client)
	if err != nil {
		return nil, err
	}
	dev, err := newDefinitionsSource(devBase, achievements.DefinitionsPath, allowedHosts, client)
	if err != nil {
		return nil, err
	}
	return &cdnDefinitions{prod: prod, dev: dev, host: host}, nil
}

func (c *cdnDefinitions) source() *definitionsSource {
	if isDevInstanceHost(c.host.Load()) {
		return c.dev
	}
	return c.prod
}

// Snapshot returns the art base of the same source as the snapshot, so one
// response never mixes catalog and art hosts.
func (c *cdnDefinitions) Snapshot(ctx context.Context) (*achievements.Snapshot, string, time.Duration) {
	source := c.source()
	snap, retry := source.Snapshot(ctx)
	return snap, source.artBase, retry
}

func newDefinitionsSource(base, path string, allowedHosts map[string]struct{}, client *http.Client) (*definitionsSource, error) {
	u, err := url.Parse(base)
	if err != nil {
		return nil, fmt.Errorf("definitions base: %w", err)
	}
	artBase := u.JoinPath(achievementsArtPath).String()
	u = u.JoinPath(path)
	if u.Scheme != "https" || u.User != nil {
		return nil, fmt.Errorf("definitions URL %q must be plain https", u.Redacted())
	}
	if _, ok := allowedHosts[u.Hostname()]; !ok {
		return nil, fmt.Errorf("definitions host %q is not allowlisted", u.Hostname())
	}
	c := *client
	c.Timeout = definitionsFetchTimeout
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &definitionsSource{url: u.String(), artBase: artBase, client: &c, now: time.Now, coldStartWait: definitionsColdStartWait, logger: log.DefaultLogger}, nil
}

func (s *definitionsSource) Snapshot(ctx context.Context) (*achievements.Snapshot, time.Duration) {
	flight := s.refreshIfDue()
	if snap := s.current.Load(); snap != nil {
		return snap, 0
	}
	if flight != nil {
		wait := time.NewTimer(s.coldStartWait)
		defer wait.Stop()
		select {
		case <-flight:
		case <-wait.C:
		case <-ctx.Done():
		}
		if snap := s.current.Load(); snap != nil {
			return snap, 0
		}
	}
	return nil, s.retryAfter()
}

func (s *definitionsSource) refreshIfDue() chan struct{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.flight != nil {
		return s.flight
	}
	now := s.now()
	loaded := s.current.Load() != nil
	if now.Before(s.retryAt) || (loaded && now.Sub(s.checkedAt) < definitionsRevalidateAfter) {
		return nil
	}
	etag := ""
	if loaded {
		etag = s.etag
	}
	s.flight = make(chan struct{})
	go s.refresh(s.flight, etag)
	return s.flight
}

func (s *definitionsSource) refresh(done chan struct{}, etag string) {
	snap, newETag, err := s.fetch(etag)

	s.mu.Lock()
	defer func() {
		s.flight = nil
		s.mu.Unlock()
		close(done)
	}()
	now := s.now()
	if err != nil {
		s.failures++
		s.retryAt = now.Add(definitionsBackoff(s.failures))
		s.logger.Warn("achievement definitions fetch failed, keeping the last good copy", "error", err, "failures", s.failures, "loaded", s.current.Load() != nil)
		return
	}
	if current := s.current.Load(); current != nil && snap != nil {
		achievementIDs, actions := unreadableEvaluable(current, snap)
		sources := unreadableSources(current, snap)
		reason := ""
		switch {
		case len(snap.Catalog.Achievements) == 0:
			reason = "no-evaluable-definitions"
		case len(achievementIDs)+len(actions)+len(sources) > 0:
			reason = "unreadable-entries"
		}
		if reason != "" {
			s.failures++
			s.retryAt = now.Add(definitionsBackoff(s.failures))
			s.logger.Warn(msgDefinitionsRefreshRejected, "reason", reason,
				"definitionsVersion", current.Version, "rejectedDefinitionsVersion", snap.Version,
				"unreadableAchievements", achievementIDs, "unreadableActions", actions, "unreadableSources", sources, "failures", s.failures)
			return
		}
	}
	s.failures = 0
	s.retryAt = time.Time{}
	s.checkedAt = now
	if snap == nil {
		return
	}
	if len(snap.Skipped) > 0 {
		s.logger.Warn("achievement definitions loaded with skipped entries", "version", snap.Version, "skipped", len(snap.Skipped))
	}
	s.etag = newETag
	s.current.Store(snap)
}

// unreadableEvaluable lists the definitions and registry actions current
// evaluates that next carries but skipped as unreadable. One next leaves out is
// a removal, unless next also skipped entries it cannot name (an achievement
// with no readable id, or skips past the listed cap): then an absent entry may
// be one of them and is counted as unreadable.
func unreadableEvaluable(current, next *achievements.Snapshot) (achievementIDs, actions []string) {
	skippedDefs, skippedActions, skippedEntities := map[string]bool{}, map[string]bool{}, map[string]bool{}
	unnamedDefs, unnamedAll := false, false
	for _, sk := range next.Skipped {
		switch sk.What {
		case "achievement":
			if strings.HasPrefix(sk.ID, "#") {
				unnamedDefs = true
			}
			skippedDefs[sk.ID] = true
		case "action":
			skippedActions[sk.ID] = true
		case "entity":
			skippedEntities[sk.ID] = true
		case "bundle":
			unnamedAll = true
		}
	}

	evaluable := map[string]bool{}
	for _, d := range next.Catalog.Achievements {
		evaluable[d.ID] = true
	}
	for _, d := range current.Catalog.Achievements {
		if !evaluable[d.ID] && (skippedDefs[d.ID] || unnamedDefs || unnamedAll) {
			achievementIDs = append(achievementIDs, d.ID)
		}
	}
	for entity, e := range current.Registry.Entities {
		for name := range e.Actions {
			pair := entity + "." + name
			if _, ok := next.Registry.Entities[entity].Actions[name]; !ok && (skippedActions[pair] || skippedEntities[entity] || unnamedAll) {
				actions = append(actions, pair)
			}
		}
	}
	slices.Sort(actions)
	return achievementIDs, actions
}

// unreadableSources lists the Echo sources current maps that next skipped as
// unreadable. A skipped source drops alone while its action stays readable, so
// without this a broken refresh would silently stop counting a live interaction.
func unreadableSources(current, next *achievements.Snapshot) []string {
	skipped, unnamed := map[string]bool{}, false
	for _, sk := range next.Skipped {
		switch sk.What {
		case "source":
			skipped[sk.ID] = true
			unnamed = unnamed || strings.Contains(sk.ID, "#")
		case "bundle":
			unnamed = true
		}
	}
	kept := map[string]bool{}
	for _, name := range next.Registry.SourceNames() {
		kept[name] = true
	}
	var names []string
	for _, name := range current.Registry.SourceNames() {
		if !kept[name] && (skipped[name] || unnamed) {
			names = append(names, name)
		}
	}
	return names
}

// fetch returns a nil snapshot and no error on 304.
func (s *definitionsSource) fetch(etag string) (*achievements.Snapshot, string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), definitionsFetchTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.url, nil)
	if err != nil {
		return nil, "", err
	}
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = resp.Body.Close() }()

	switch {
	case resp.StatusCode == http.StatusNotModified && etag != "":
		return nil, etag, nil
	case resp.StatusCode != http.StatusOK:
		return nil, "", fmt.Errorf("definitions: status %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, achievements.MaxBundleBytes+1))
	if err != nil {
		return nil, "", err
	}
	if len(body) > achievements.MaxBundleBytes {
		return nil, "", errors.New("definitions: body over the size cap")
	}
	snap, err := achievements.LoadBundle(body)
	if err != nil {
		return nil, "", err
	}
	return snap, resp.Header.Get("ETag"), nil
}

func (s *definitionsSource) retryAfter() time.Duration {
	s.mu.Lock()
	defer s.mu.Unlock()
	return max(s.retryAt.Sub(s.now()), time.Second)
}

func definitionsBackoff(failures int) time.Duration {
	d := definitionsBackoffMin
	for i := 1; i < failures && d < definitionsBackoffMax; i++ {
		d *= 2
	}
	return min(d, definitionsBackoffMax)
}

func AchievementDefinitions() definitionsProvider {
	definitions, err := processDefinitions()
	if err != nil {
		return nil
	}
	return definitions
}
