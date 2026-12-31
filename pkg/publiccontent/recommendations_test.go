package publiccontent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/grafana/grafana-pathfinder-app/pkg/services"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
)

// stubFetcher returns a packageRepositoryFetcher backed by a counter, so
// tests can assert how many upstream calls happened. The fetcher ignores
// `maxBytes` because tests inject pre-sized payloads; the per-fetch cap
// behavior is covered by TestDefaultPackageRepositoryFetcher_RespectsMaxBytes.
func stubFetcher(t *testing.T, payload []byte, err error) (packageRepositoryFetcher, *int32) {
	t.Helper()
	var calls int32
	return func(ctx context.Context, rawURL string, maxBytes int64) ([]byte, error) {
		atomic.AddInt32(&calls, 1)
		if err != nil {
			return nil, err
		}
		return payload, nil
	}, &calls
}

func withFetcherOverride(t *testing.T, fn packageRepositoryFetcher) {
	t.Helper()
	prev := packageRepositoryFetcherOverride
	packageRepositoryFetcherOverride = fn
	t.Cleanup(func() {
		packageRepositoryFetcherOverride = prev
	})
}

func withFrozenTime(t *testing.T, base time.Time) func(time.Duration) {
	t.Helper()
	prev := timeNow
	current := base
	timeNow = func() time.Time { return current }
	t.Cleanup(func() { timeNow = prev })
	return func(advance time.Duration) {
		current = current.Add(advance)
	}
}

func validPayload(t *testing.T) []byte {
	t.Helper()
	raw := map[string]map[string]any{
		"prom-101": {
			"path":        "prom-101/v1.0.0",
			"type":        "guide",
			"title":       "Prometheus 101",
			"description": "Intro",
			"targeting": map[string]any{
				"match": map[string]any{"urlPrefix": "/connections"},
			},
		},
		"untargeted": {
			"path": "untargeted/v1.0.0",
			// no targeting -> kept in the response (for by-ID resolution) but
			// skipped by manifest enrichment
		},
		"no-path": {
			"targeting": map[string]any{
				"match": map[string]any{"urlPrefix": "/explore"},
			},
		},
	}
	body, err := json.Marshal(raw)
	if err != nil {
		t.Fatal(err)
	}
	return body
}

func TestHandlePackageRecommendations_Success(t *testing.T) {
	resetPackageRecommendationsCache()
	advance := withFrozenTime(t, time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC))
	_ = advance
	fetcher, calls := stubFetcher(t, validPayload(t), nil)
	withFetcherOverride(t, fetcher)

	resetPackageRecommendationsCache()
	t.Cleanup(resetPackageRecommendationsCache)
	req := httptest.NewRequest(http.MethodGet, "/package-recommendations", nil)
	rr := httptest.NewRecorder()
	serveRecommendations(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rr.Code, rr.Body.String())
	}

	var resp PackageRecommendationsResponse
	if err := json.NewDecoder(rr.Body).Decode(&resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if resp.BaseURL != "https://interactive-learning.grafana.net/packages/" {
		t.Errorf("BaseURL = %q", resp.BaseURL)
	}
	// Both targeted and untargeted entries survive (only `no-path` is dropped
	// because we can't build a CDN URL for it). Untargeted entries stay so
	// the milestone-by-id resolver can find them; the frontend's
	// matchesPackageEntry filters them out of the recommendation list.
	idSet := map[string]bool{}
	for _, p := range resp.Packages {
		idSet[p.ID] = true
	}
	if !idSet["prom-101"] || !idSet["untargeted"] || idSet["no-path"] {
		t.Fatalf("unexpected package set: %+v", idSet)
	}
	var prom *PackageEntry
	for i := range resp.Packages {
		if resp.Packages[i].ID == "prom-101" {
			prom = &resp.Packages[i]
		}
	}
	if prom == nil || prom.Targeting == nil {
		t.Fatalf("targeting not preserved on prom-101: %+v", prom)
	}
	// Match is now json.RawMessage so unknown predicates survive the
	// round-trip — decode into a generic map to inspect it.
	var promMatch map[string]any
	if err := json.Unmarshal(prom.Targeting.Match, &promMatch); err != nil {
		t.Fatalf("decode prom-101 match: %v", err)
	}
	if promMatch["urlPrefix"] != "/connections" {
		t.Errorf("urlPrefix not preserved on prom-101: %+v", promMatch)
	}
	// 1 repo fetch + 1 manifest fetch (targeted entry only; untargeted
	// entries resolve their manifests lazily on the frontend).
	if got := atomic.LoadInt32(calls); got != 2 {
		t.Errorf("calls = %d, want 2 (repo + 1 manifest)", got)
	}
}

func TestHandlePackageRecommendations_CachesAcrossCalls(t *testing.T) {
	resetPackageRecommendationsCache()
	withFrozenTime(t, time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC))
	fetcher, calls := stubFetcher(t, validPayload(t), nil)
	withFetcherOverride(t, fetcher)

	resetPackageRecommendationsCache()
	t.Cleanup(resetPackageRecommendationsCache)
	rr := httptest.NewRecorder()
	serveRecommendations(rr, httptest.NewRequest(http.MethodGet, "/package-recommendations", nil))
	if rr.Code != http.StatusOK {
		t.Fatalf("first call: status %d", rr.Code)
	}
	initial := atomic.LoadInt32(calls)
	for i := 0; i < 3; i++ {
		rr := httptest.NewRecorder()
		serveRecommendations(rr, httptest.NewRequest(http.MethodGet, "/package-recommendations", nil))
		if rr.Code != http.StatusOK {
			t.Fatalf("iteration %d: status %d", i, rr.Code)
		}
	}
	if got := atomic.LoadInt32(calls); got != initial {
		t.Errorf("upstream calls grew from %d to %d; expected cached", initial, got)
	}
}

func TestHandlePackageRecommendations_DetachesFetchFromRequestCancellation(t *testing.T) {
	resetPackageRecommendationsCache()
	withFrozenTime(t, time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC))

	// Wrap the stub fetcher to fail if the request context (which we cancel
	// below) leaks through. A passing test requires the handler to call us
	// with a context that is NOT canceled.
	innerFetcher, calls := stubFetcher(t, validPayload(t), nil)
	withFetcherOverride(t, func(ctx context.Context, rawURL string, maxBytes int64) ([]byte, error) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		return innerFetcher(ctx, rawURL, maxBytes)
	})

	// Build a request whose context is already canceled, mimicking a user
	// closing the panel mid-fetch. Without context detachment, the upstream
	// fetch fails and the error gets cached for 6 hours.
	resetPackageRecommendationsCache()
	t.Cleanup(resetPackageRecommendationsCache)
	cancelledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	req := httptest.NewRequest(http.MethodGet, "/package-recommendations", nil).WithContext(cancelledCtx)

	rr := httptest.NewRecorder()
	serveRecommendations(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rr.Code, rr.Body.String())
	}
	// 1 repo + 1 manifest fetch (targeted entry in validPayload), all
	// succeeding because the fetcher's ctx.Err() check passes.
	if got := atomic.LoadInt32(calls); got != 2 {
		t.Errorf("upstream calls = %d, want 2", got)
	}
}

func TestHandlePackageRecommendations_RefreshesAfterTTL(t *testing.T) {
	resetPackageRecommendationsCache()
	advance := withFrozenTime(t, time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC))
	fetcher, calls := stubFetcher(t, validPayload(t), nil)
	withFetcherOverride(t, fetcher)

	resetPackageRecommendationsCache()
	t.Cleanup(resetPackageRecommendationsCache)
	serveRecommendations(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/package-recommendations", nil))
	initial := atomic.LoadInt32(calls)
	advance(packageRepositoryCacheTTL + time.Minute)
	serveRecommendations(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/package-recommendations", nil))

	// After TTL expiry both the repo and the manifests are refetched.
	if got := atomic.LoadInt32(calls); got != initial*2 {
		t.Errorf("upstream calls = %d after TTL expiry, want %d (= 2 * initial)", got, initial*2)
	}
}

func TestHandlePackageRecommendations_StickyOnFailure(t *testing.T) {
	resetPackageRecommendationsCache()
	withFrozenTime(t, time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC))
	fetcher, calls := stubFetcher(t, nil, errors.New("network down"))
	withFetcherOverride(t, fetcher)

	resetPackageRecommendationsCache()
	t.Cleanup(resetPackageRecommendationsCache)
	for i := 0; i < 5; i++ {
		rr := httptest.NewRecorder()
		serveRecommendations(rr, httptest.NewRequest(http.MethodGet, "/package-recommendations", nil))
		if rr.Code != http.StatusServiceUnavailable {
			t.Fatalf("iteration %d: status = %d, want 503", i, rr.Code)
		}
		if !strings.Contains(rr.Body.String(), "package-index-unavailable") {
			t.Errorf("body missing error code: %s", rr.Body.String())
		}
	}
	if got := atomic.LoadInt32(calls); got != 1 {
		t.Errorf("upstream calls = %d on repeated failure; want 1 (sticky)", got)
	}
}

func TestHandlePackageRecommendations_RejectsNonGet(t *testing.T) {
	resetPackageRecommendationsCache()
	resetPackageRecommendationsCache()
	t.Cleanup(resetPackageRecommendationsCache)
	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodDelete} {
		rr := httptest.NewRecorder()
		serveRecommendations(rr, httptest.NewRequest(method, "/package-recommendations", nil))
		if rr.Code != http.StatusMethodNotAllowed {
			t.Errorf("%s: status = %d, want 405", method, rr.Code)
		}
	}
}

func TestHandlePackageRecommendations_RejectsParseFailure(t *testing.T) {
	resetPackageRecommendationsCache()
	withFrozenTime(t, time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC))
	fetcher, _ := stubFetcher(t, []byte("not-json"), nil)
	withFetcherOverride(t, fetcher)

	resetPackageRecommendationsCache()
	t.Cleanup(resetPackageRecommendationsCache)
	rr := httptest.NewRecorder()
	serveRecommendations(rr, httptest.NewRequest(http.MethodGet, "/package-recommendations", nil))
	if rr.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", rr.Code)
	}
}

func TestIsAllowedInteractiveLearningHost(t *testing.T) {
	cases := []struct {
		url  string
		want bool
	}{
		{"https://interactive-learning.grafana.net/packages/repository.json", true},
		{"https://interactive-learning.grafana-dev.net/packages/repository.json", true},
		{"https://interactive-learning.grafana-ops.net/x.json", true},
		// Wrong scheme.
		{"http://interactive-learning.grafana.net/packages/repository.json", false},
		// Not allowlisted.
		{"https://evil.example.com/repository.json", false},
		// Subdomain attack: hostname matched by exact equality, not suffix.
		{"https://interactive-learning.grafana.net.evil.com/repository.json", false},
		// Garbage.
		{"::not a url::", false},
	}
	for _, tc := range cases {
		if got := isAllowedInteractiveLearningHost(tc.url); got != tc.want {
			t.Errorf("isAllowedInteractiveLearningHost(%q) = %v, want %v", tc.url, got, tc.want)
		}
	}
}

func TestFetchAndParsePackageRepository_RejectsDisallowedHost(t *testing.T) {
	_, _, err := fetchAndParsePackageRepository(context.Background(), "https://evil.example.com/repository.json")
	if err == nil || !strings.Contains(err.Error(), "host not allowed") {
		t.Fatalf("expected host-not-allowed error, got %v", err)
	}
}

func TestEnrichPackagesWithManifests_InlinesParsedJSON(t *testing.T) {
	resetPackageRecommendationsCache()
	withFrozenTime(t, time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC))

	repoBody := []byte(`{
		"prom-101": {"path": "prom-101/v1", "type": "guide", "title": "Prom",
			"targeting": {"match": {"urlPrefix": "/connections"}}},
		"prom-lj": {"path": "prom-lj/v1", "type": "path", "title": "Prom journey",
			"targeting": {"match": {"urlPrefix": "/connections"}}},
		"milestone-only": {"path": "milestone-only/v1", "type": "guide"}
	}`)
	manifestBody := []byte(`{
		"id": "prom-lj",
		"type": "path",
		"description": "Connect Prom step by step.",
		"milestones": ["intro", "install", "verify"]
	}`)

	calls := map[string]int{}
	var mu sync.Mutex
	// `maxBytes` is asserted on per-URL: manifests must use the tighter
	// 256 KB cap, the repo index gets 5 MB. Without the per-fetch cap
	// (Bug 3), all URLs would receive the larger repository limit.
	manifestCalls := make(map[string]int64)
	fetcher := func(_ context.Context, rawURL string, maxBytes int64) ([]byte, error) {
		mu.Lock()
		calls[rawURL]++
		mu.Unlock()
		switch {
		case strings.HasSuffix(rawURL, "repository.json"):
			if maxBytes != packageRepositoryMaxBytes {
				return nil, fmt.Errorf("repo fetch maxBytes = %d, want %d", maxBytes, packageRepositoryMaxBytes)
			}
			return repoBody, nil
		case strings.HasSuffix(rawURL, "/prom-lj/v1/manifest.json"):
			mu.Lock()
			manifestCalls[rawURL] = maxBytes
			mu.Unlock()
			return manifestBody, nil
		case strings.HasSuffix(rawURL, "/prom-101/v1/manifest.json"):
			mu.Lock()
			manifestCalls[rawURL] = maxBytes
			mu.Unlock()
			return nil, errors.New("manifest unavailable") // partial failure should not break the response
		default:
			return nil, fmt.Errorf("unexpected URL %q", rawURL)
		}
	}
	withFetcherOverride(t, fetcher)

	resetPackageRecommendationsCache()
	t.Cleanup(resetPackageRecommendationsCache)
	rr := httptest.NewRecorder()
	serveRecommendations(rr, httptest.NewRequest(http.MethodGet, "/package-recommendations", nil))

	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rr.Code, rr.Body.String())
	}

	var resp PackageRecommendationsResponse
	if err := json.NewDecoder(rr.Body).Decode(&resp); err != nil {
		t.Fatalf("decode: %v", err)
	}

	if len(resp.Packages) != 3 {
		t.Fatalf("expected 3 packages, got %d", len(resp.Packages))
	}

	var promLJ *PackageEntry
	var prom101 *PackageEntry
	var milestoneOnly *PackageEntry
	for i := range resp.Packages {
		switch resp.Packages[i].ID {
		case "prom-lj":
			promLJ = &resp.Packages[i]
		case "prom-101":
			prom101 = &resp.Packages[i]
		case "milestone-only":
			milestoneOnly = &resp.Packages[i]
		}
	}

	if promLJ == nil || promLJ.Manifest == nil {
		t.Fatalf("prom-lj manifest was not inlined: %+v", promLJ)
	}
	if got := promLJ.Manifest["id"]; got != "prom-lj" {
		t.Errorf("manifest.id = %v, want prom-lj", got)
	}
	milestones, ok := promLJ.Manifest["milestones"].([]interface{})
	if !ok || len(milestones) != 3 {
		t.Errorf("milestones not preserved: %v", promLJ.Manifest["milestones"])
	}

	if prom101 == nil {
		t.Fatal("prom-101 missing from response")
	}
	if prom101.Manifest != nil {
		t.Errorf("prom-101 manifest should be nil after fetch failure, got %+v", prom101.Manifest)
	}

	// Untargeted entries survive in the response but are never enriched —
	// their manifests resolve lazily via OnlineCdnPackageResolver.
	if milestoneOnly == nil {
		t.Fatal("milestone-only missing from response")
	}
	if milestoneOnly.Manifest != nil {
		t.Errorf("milestone-only manifest should be nil (untargeted, not enriched), got %+v", milestoneOnly.Manifest)
	}
	mu.Lock()
	for url := range calls {
		if strings.Contains(url, "milestone-only") {
			t.Errorf("untargeted entry's manifest was fetched: %s", url)
		}
	}
	mu.Unlock()

	// Bug 3 regression: every manifest fetch must request the tighter
	// 256 KB cap, not the 5 MB repository cap.
	mu.Lock()
	defer mu.Unlock()
	if len(manifestCalls) != 2 {
		t.Fatalf("expected 2 manifest fetches, got %d (%v)", len(manifestCalls), manifestCalls)
	}
	for url, got := range manifestCalls {
		if got != packageManifestMaxBytes {
			t.Errorf("manifest fetch %q maxBytes = %d, want %d (manifest cap, not repo cap)",
				url, got, packageManifestMaxBytes)
		}
	}
}

func withEnrichBudgetOverride(t *testing.T, d time.Duration) {
	t.Helper()
	prev := packageManifestEnrichTotalBudget
	packageManifestEnrichTotalBudget = d
	t.Cleanup(func() { packageManifestEnrichTotalBudget = prev })
}

// slowManifestRepo builds a repo index with n targeted entries and a fetcher
// whose manifest branch blocks until its context expires — simulating a CDN
// slow enough to trip the total enrichment budget.
func slowManifestRepo(t *testing.T, n int) packageRepositoryFetcher {
	t.Helper()
	raw := map[string]map[string]any{}
	for i := 0; i < n; i++ {
		raw[fmt.Sprintf("pkg-%d", i)] = map[string]any{
			"path":      fmt.Sprintf("pkg-%d/v1", i),
			"type":      "guide",
			"targeting": map[string]any{"match": map[string]any{"urlPrefix": "/connections"}},
		}
	}
	repoBody, err := json.Marshal(raw)
	if err != nil {
		t.Fatal(err)
	}
	return func(ctx context.Context, rawURL string, maxBytes int64) ([]byte, error) {
		if strings.HasSuffix(rawURL, "repository.json") {
			return repoBody, nil
		}
		<-ctx.Done()
		return nil, ctx.Err()
	}
}

func TestEnrichPackagesWithManifests_RespectsTotalBudget(t *testing.T) {
	resetPackageRecommendationsCache()
	withFrozenTime(t, time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC))
	withEnrichBudgetOverride(t, 100*time.Millisecond)
	withFetcherOverride(t, slowManifestRepo(t, 64))

	resetPackageRecommendationsCache()
	t.Cleanup(resetPackageRecommendationsCache)
	start := time.Now()
	rr := httptest.NewRecorder()
	serveRecommendations(rr, httptest.NewRequest(http.MethodGet, "/package-recommendations", nil))
	elapsed := time.Since(start)

	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rr.Code, rr.Body.String())
	}
	// Generous ceiling: the response must arrive in ~budget time, not
	// batches × per-fetch-timeout.
	if elapsed > 2*time.Second {
		t.Errorf("handler took %v; budget should bound it near 100ms", elapsed)
	}

	var resp PackageRecommendationsResponse
	if err := json.NewDecoder(rr.Body).Decode(&resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(resp.Packages) != 64 {
		t.Fatalf("expected all 64 packages in response, got %d", len(resp.Packages))
	}
	for _, p := range resp.Packages {
		if p.Manifest != nil {
			t.Errorf("package %s has a manifest despite budget expiry", p.ID)
		}
	}

	packageCacheMu.Lock()
	partial := packageCache != nil && packageCache.partial
	packageCacheMu.Unlock()
	if !partial {
		t.Error("budget-expired response was not cached as partial")
	}
}

func TestHandlePackageRecommendations_PartialResultUsesShortTTL(t *testing.T) {
	resetPackageRecommendationsCache()
	advance := withFrozenTime(t, time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC))
	withEnrichBudgetOverride(t, 50*time.Millisecond)

	var repoFetches int32
	slow := slowManifestRepo(t, 4)
	withFetcherOverride(t, func(ctx context.Context, rawURL string, maxBytes int64) ([]byte, error) {
		if strings.HasSuffix(rawURL, "repository.json") {
			atomic.AddInt32(&repoFetches, 1)
		}
		return slow(ctx, rawURL, maxBytes)
	})

	resetPackageRecommendationsCache()
	t.Cleanup(resetPackageRecommendationsCache)
	serveRecommendations(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/package-recommendations", nil))
	if got := atomic.LoadInt32(&repoFetches); got != 1 {
		t.Fatalf("repo fetches = %d, want 1", got)
	}

	// Within the short TTL the partial result is served from cache.
	advance(packageRepositoryPartialCacheTTL - time.Minute)
	serveRecommendations(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/package-recommendations", nil))
	if got := atomic.LoadInt32(&repoFetches); got != 1 {
		t.Errorf("repo fetches = %d before partial TTL expiry, want 1", got)
	}

	// Past the short TTL the partial result is refetched — this time let the
	// manifests succeed instantly so the refresh completes within budget.
	withFetcherOverride(t, func(ctx context.Context, rawURL string, maxBytes int64) ([]byte, error) {
		if strings.HasSuffix(rawURL, "repository.json") {
			atomic.AddInt32(&repoFetches, 1)
			return slow(ctx, rawURL, maxBytes)
		}
		return []byte(`{"id": "x", "type": "guide"}`), nil
	})
	advance(2 * time.Minute)
	serveRecommendations(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/package-recommendations", nil))
	if got := atomic.LoadInt32(&repoFetches); got != 2 {
		t.Errorf("repo fetches = %d after partial TTL expiry, want 2", got)
	}

	// The refreshed result enriched fully, so it's complete and now honours
	// the long TTL: another short-TTL-sized advance must NOT refetch.
	advance(packageRepositoryPartialCacheTTL + time.Minute)
	serveRecommendations(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/package-recommendations", nil))
	if got := atomic.LoadInt32(&repoFetches); got != 2 {
		t.Errorf("repo fetches = %d; complete result must use the 6h TTL, want 2", got)
	}
}

func TestBuildPackageFileURL_NormalizesSlashes(t *testing.T) {
	cases := []struct {
		baseURL string
		path    string
		file    string
		want    string
	}{
		{"https://x.example/packages/", "foo/", "content.json", "https://x.example/packages/foo/content.json"},
		{"https://x.example/packages/", "/foo", "manifest.json", "https://x.example/packages/foo/manifest.json"},
		{"https://x.example/packages", "foo", "content.json", "https://x.example/packages/foo/content.json"},
		{"https://x.example/packages/", "/foo/bar/", "content.json", "https://x.example/packages/foo/bar/content.json"},
		{"", "foo", "content.json", ""},
		{"https://x.example/packages/", "", "content.json", ""},
		{"https://x.example/packages/", "foo", "", ""},
	}
	for _, tc := range cases {
		if got := buildPackageFileURL(tc.baseURL, tc.path, tc.file); got != tc.want {
			t.Errorf("buildPackageFileURL(%q,%q,%q) = %q; want %q",
				tc.baseURL, tc.path, tc.file, got, tc.want)
		}
	}
}

func TestDefaultPackageRepositoryFetcher_RespectsMaxBytes(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Stream more than the limit.
		_, _ = w.Write(make([]byte, packageRepositoryMaxBytes+1024))
	}))
	t.Cleanup(srv.Close)

	// We can't go through the allowlist (httptest URL won't match), so call
	// the fetcher directly. It only enforces size + status, not allowlist.
	body, err := defaultPackageRepositoryFetcher(context.Background(), srv.URL, packageRepositoryMaxBytes)
	if err == nil {
		t.Fatalf("expected size-limit error, got nil; body len = %d", len(body))
	}
	if !strings.Contains(err.Error(), fmt.Sprintf("%d bytes", packageRepositoryMaxBytes)) {
		t.Errorf("error missing size info: %v", err)
	}
}

// TestDefaultPackageRepositoryFetcher_BoundsBufferAtMaxBytes proves Bug 3 is
// fixed at the source: the fetcher reads at most maxBytes+1 even when the
// upstream sends a much larger body, so a misconfigured manifest can't cause
// 8 concurrent goroutines to allocate 5 MB each transiently.
func TestDefaultPackageRepositoryFetcher_BoundsBufferAtMaxBytes(t *testing.T) {
	const tinyCap = int64(1024)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 5 MB body — vastly exceeds the 1 KB cap we're going to pass.
		_, _ = w.Write(make([]byte, packageRepositoryMaxBytes))
	}))
	t.Cleanup(srv.Close)

	body, err := defaultPackageRepositoryFetcher(context.Background(), srv.URL, tinyCap)
	if err == nil {
		t.Fatalf("expected size-limit error, got nil")
	}
	// LimitReader truncates at maxBytes+1, so we should never have buffered
	// more than that even though the server tried to send 5 MB. (This is
	// observable via the error message rather than memory introspection.)
	if !strings.Contains(err.Error(), fmt.Sprintf("%d bytes", tinyCap)) {
		t.Errorf("error should reference the tighter manifest cap (%d), got: %v", tinyCap, err)
	}
	_ = body
}

// TestPackageMatchPreservesUnknownPredicates is the end-to-end regression
// test for Bug 1: when an upstream entry uses a predicate the lightweight
// matcher doesn't understand (e.g. urlRegex), the original key must survive
// the round-trip through Go and reach the frontend so its
// usesOnlySupportedMatchPredicates can fail closed. Before the fix, the
// match deserialized into a typed struct that silently dropped urlRegex,
// reserialized as `{}`, and the frontend then matched it against every page.
func TestPackageMatchPreservesUnknownPredicates(t *testing.T) {
	resetPackageRecommendationsCache()
	withFrozenTime(t, time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC))

	body := []byte(`{
		"assistant-self-hosted": {
			"path": "assistant-self-hosted/v1",
			"type": "guide",
			"title": "Assistant",
			"targeting": {
				"match": {
					"and": [
						{"or": [
							{"urlRegex": "^/?$"},
							{"urlPrefix": "/connections"}
						]},
						{"targetPlatform": "oss"},
						{"datasource": "prometheus"}
					]
				}
			}
		}
	}`)
	fetcher, _ := stubFetcher(t, body, nil)
	withFetcherOverride(t, fetcher)

	resetPackageRecommendationsCache()
	t.Cleanup(resetPackageRecommendationsCache)
	rr := httptest.NewRecorder()
	serveRecommendations(rr, httptest.NewRequest(http.MethodGet, "/package-recommendations", nil))
	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rr.Code, rr.Body.String())
	}

	var resp PackageRecommendationsResponse
	if err := json.NewDecoder(rr.Body).Decode(&resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(resp.Packages) != 1 {
		t.Fatalf("expected 1 package, got %d", len(resp.Packages))
	}
	entry := resp.Packages[0]
	if entry.Targeting == nil || len(entry.Targeting.Match) == 0 {
		t.Fatalf("targeting.match missing: %+v", entry)
	}

	// Re-marshal then re-decode the entry's match into a generic map and
	// search the tree for the unknown predicate keys. This mimics what the
	// frontend's `Object.keys` walk would see at runtime.
	var match map[string]any
	if err := json.Unmarshal(entry.Targeting.Match, &match); err != nil {
		t.Fatalf("decode match: %v", err)
	}
	if !findKeyInExpr(match, "urlRegex") {
		t.Errorf("urlRegex was dropped during the round-trip; frontend can no longer reject it. match=%v", match)
	}
	if !findKeyInExpr(match, "datasource") {
		t.Errorf("datasource was dropped during the round-trip; frontend can no longer reject it. match=%v", match)
	}
}

// findKeyInExpr walks a match expression looking for `key` anywhere in the
// tree (including inside `and`/`or` arrays). Used by the Bug 1 regression
// test to assert that unknown predicate keys survive serialization.
func findKeyInExpr(node any, key string) bool {
	switch n := node.(type) {
	case map[string]any:
		if _, ok := n[key]; ok {
			return true
		}
		for _, v := range n {
			if findKeyInExpr(v, key) {
				return true
			}
		}
	case []any:
		for _, v := range n {
			if findKeyInExpr(v, key) {
				return true
			}
		}
	}
	return false
}

// TestGetCachedPackageRecommendations_ReleasesMutexDuringFetch is the Bug 2
// regression test: concurrent callers must not serialize on packageCacheMu
// while the upstream fetch is running. Before the fix, all callers blocked
// on the mutex for the full ~50 s manifest fan-out; now the second caller
// joins the in-flight refresh and they both return when the fetch completes.
func TestGetCachedPackageRecommendations_ReleasesMutexDuringFetch(t *testing.T) {
	resetPackageRecommendationsCache()
	withFrozenTime(t, time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC))

	// The fetcher blocks until `release` is closed, simulating a slow CDN.
	// We use this to prove the second caller doesn't wait on the cache
	// mutex (it would deadlock the test if it did, because the first
	// caller is still holding the mutex with the old code).
	//
	// We track repo fetches separately from manifest fetches: dedup means
	// the *refresh* runs once even though each refresh may fan out to many
	// manifest URLs.
	release := make(chan struct{})
	started := make(chan struct{})
	var repoFetches int32
	var startedOnce sync.Once
	withFetcherOverride(t, func(ctx context.Context, rawURL string, maxBytes int64) ([]byte, error) {
		if strings.HasSuffix(rawURL, "repository.json") {
			atomic.AddInt32(&repoFetches, 1)
			startedOnce.Do(func() { close(started) })
			<-release
			return validPayload(t), nil
		}
		// Manifest fetch — return immediately with an unparseable body so
		// the manifest fan-out doesn't itself block the test. The packages
		// stay in the response without manifests, which is fine.
		return []byte("not-json"), nil
	})

	resetPackageRecommendationsCache()
	t.Cleanup(resetPackageRecommendationsCache)

	// Caller 1: starts the refresh, blocks on `release`.
	type result struct {
		resp *PackageRecommendationsResponse
		err  error
	}
	c1 := make(chan result, 1)
	go func() {
		resp, err := getCachedPackageRecommendations(context.Background())
		c1 <- result{resp, err}
	}()

	// Wait until the upstream fetch is in progress before launching caller 2.
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		close(release)
		t.Fatal("first call never reached upstream fetch")
	}

	// Caller 2: must NOT block on packageCacheMu. With the bug, this would
	// time out because caller 1 holds the mutex through the (still-blocked)
	// fetch.
	c2 := make(chan result, 1)
	go func() {
		resp, err := getCachedPackageRecommendations(context.Background())
		c2 <- result{resp, err}
	}()

	// Caller 2 should be parked on the inflight channel. Verify it hasn't
	// returned (the fetch hasn't been released yet) but also hasn't crashed.
	select {
	case r := <-c2:
		close(release)
		t.Fatalf("caller 2 returned before fetch completed: %+v / %v", r.resp, r.err)
	case <-time.After(50 * time.Millisecond):
		// Good — caller 2 is waiting on the inflight channel.
	}

	close(release)

	want := []chan result{c1, c2}
	for i, ch := range want {
		select {
		case r := <-ch:
			if r.err != nil {
				t.Errorf("caller %d: err = %v", i+1, r.err)
			}
			if r.resp == nil {
				t.Errorf("caller %d: resp = nil", i+1)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("caller %d never returned", i+1)
		}
	}

	// Crucially: the upstream repository was hit exactly once. Both callers
	// shared the in-flight refresh. (The manifest fan-out runs once per
	// refresh, which is also fine — what we're proving here is that we
	// don't run the *whole* refresh twice when two callers race.)
	if got := atomic.LoadInt32(&repoFetches); got != 1 {
		t.Errorf("repo fetch calls = %d, want 1 (in-flight dedup)", got)
	}
}

// TestGetCachedPackageRecommendations_WaiterRespectsContextCancellation
// proves the fix in Bug 2 doesn't introduce a new deadlock risk: a waiter
// whose own context is cancelled returns immediately rather than blocking
// for the duration of the slow upstream fetch.
func TestGetCachedPackageRecommendations_WaiterRespectsContextCancellation(t *testing.T) {
	resetPackageRecommendationsCache()
	withFrozenTime(t, time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC))

	release := make(chan struct{})
	started := make(chan struct{})
	var once sync.Once
	withFetcherOverride(t, func(ctx context.Context, rawURL string, maxBytes int64) ([]byte, error) {
		once.Do(func() { close(started) })
		<-release
		return validPayload(t), nil
	})

	resetPackageRecommendationsCache()
	t.Cleanup(resetPackageRecommendationsCache)

	// The refresh writes the shared cache when it finishes, so the test must
	// not return before it does or it lands in the next test's cache.
	refreshed := make(chan struct{})
	t.Cleanup(func() {
		close(release)
		<-refreshed
	})
	go func() {
		defer close(refreshed)
		_, _ = getCachedPackageRecommendations(context.Background())
	}()
	<-started

	waiterCtx, cancel := context.WithCancel(context.Background())
	cancel()
	resp, err := getCachedPackageRecommendations(waiterCtx)
	if err == nil {
		t.Fatalf("expected ctx.Err(), got resp=%+v", resp)
	}
	if !errors.Is(err, context.Canceled) {
		t.Errorf("err = %v, want context.Canceled", err)
	}
}

func TestOnlinePathGuides(t *testing.T) {
	const repoBody = `{
		"assigned-targeted": {"path": "assigned-targeted/v1", "type": "path",
			"targeting": {"match": {"urlPrefix": "/x"}}},
		"assigned-untargeted": {"path": "assigned-untargeted/v1", "type": "path"},
		"no-milestones": {"path": "no-milestones/v1", "type": "path"},
		"tracked": {"path": "tracked/v1", "type": "path"},
		"tracked-journey": {"path": "tracked-journey/v1", "type": "journey"},
		"m1": {"path":"guides/m1","type":"guide"},
		"m2": {"path":"guides/m2","type":"guide"},
		"m3": {"path":"guides/m3","type":"guide"},
		"m4": {"path":"guides/m4","type":"guide"}
	}`
	manifests := map[string]string{
		"m1": `{}`, "m2": `{}`, "m3": `{}`, "m4": `{}`,
		"assigned-targeted":   `{"id": "assigned-targeted", "milestones": ["m1", "m2"]}`,
		"assigned-untargeted": `{"id": "assigned-untargeted", "milestones": ["m3"]}`,
		"no-milestones":       `{"id": "no-milestones", "milestones": []}`,
		"tracked":             `{"id": "tracked", "type": "path", "milestones": ["m1"], "tracks": [{"trackId": "ops", "label": "Ops", "guides": ["m4", "m1"]}, {"trackId": "empty", "label": "Empty", "guides": []}]}`,
		"tracked-journey":     `{"id": "tracked-journey", "type": "journey", "milestones": ["m1"], "tracks": [{"trackId": "ops", "label": "Ops", "guides": ["m4"]}]}`,
	}

	// setup installs a fetcher serving the repo and manifests and returns the
	// per-target manifest fetch counts.
	setup := func(t *testing.T, manifestErr error) map[string]int {
		t.Helper()
		resetPackageRecommendationsCache()
		withFrozenTime(t, time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC))
		fetches := map[string]int{}
		withFetcherOverride(t, func(_ context.Context, rawURL string, _ int64) ([]byte, error) {
			if strings.HasSuffix(rawURL, "repository.json") {
				return []byte(repoBody), nil
			}
			for id, manifest := range manifests {
				if strings.HasSuffix(rawURL, "/"+id+"/v1/manifest.json") || strings.HasSuffix(rawURL, "/guides/"+id+"/manifest.json") {
					fetches[id]++
					if manifestErr != nil {
						return nil, manifestErr
					}
					return []byte(manifest), nil
				}
			}
			return nil, fmt.Errorf("unexpected URL %q", rawURL)
		})
		return fetches
	}

	cases := []struct {
		name        string
		target      string
		track       string
		prime       bool
		manifestErr error
		wantGuides  []string
		wantFound   bool
		wantErr     bool
		wantFetches int
	}{
		{name: "enriched manifest is reused without refetch", target: "assigned-targeted", prime: true, wantGuides: []string{"m1", "m2"}, wantFound: true},
		{name: "unenriched manifest is fetched on demand once", target: "assigned-untargeted", wantGuides: []string{"m3"}, wantFound: true, wantFetches: 1},
		{name: "unknown target is not found", target: "does-not-exist"},
		{name: "track guides are read in declared order", target: "tracked", track: "ops", wantGuides: []string{"m4", "m1"}, wantFound: true, wantFetches: 1},
		{name: "track without guides is found with none", target: "tracked", track: "empty", wantFound: true, wantFetches: 1},
		{name: "unknown track is found with no guides", target: "tracked", track: "missing", wantFound: true, wantFetches: 1},
		{name: "journey declares no tracks", target: "tracked-journey", track: "ops", wantFound: true, wantFetches: 1},
		{name: "empty milestones is found with no guides", target: "no-milestones", wantFound: true, wantFetches: 1},
		{name: "manifest fetch failure is an error", target: "assigned-untargeted", manifestErr: errors.New("manifest unavailable"), wantFound: true, wantErr: true, wantFetches: 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fetches := setup(t, tc.manifestErr)
			if tc.prime {
				if _, err := getCachedPackageRecommendations(context.Background()); err != nil {
					t.Fatal(err)
				}
				fetches[tc.target] = 0
			}

			guides, found, err := onlinePathGuides(log.DefaultLogger)(context.Background(), tc.target, tc.track, "")

			if (err != nil) != tc.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, tc.wantErr)
			}
			if found != tc.wantFound {
				t.Errorf("found = %v, want %v", found, tc.wantFound)
			}
			var wantGuides []services.AssignmentGuideIdentity
			for _, id := range tc.wantGuides {
				wantGuides = append(wantGuides, services.OnlineAssignmentGuide(id))
			}
			if !reflect.DeepEqual(guides, wantGuides) {
				t.Errorf("guides = %v, want %v", guides, wantGuides)
			}
			if fetches[tc.target] != tc.wantFetches {
				t.Errorf("manifest fetches = %d, want %d", fetches[tc.target], tc.wantFetches)
			}
		})
	}
}

func TestFetchAndParsePackageRepository_IsolatesBadEntries(t *testing.T) {
	payload := []byte(`{
		"full": {"path": "full/v1", "type": "path", "title": "Full", "description": "All fields",
			"targeting": {"match": {"and": [ {"urlPrefix": "/a"}, {"cohort": "beta"} ]}}, "translations": ["ja", "pt-br"]},
		"null-fields": {"path": "null-fields/v1", "type": null, "title": null, "description": null, "targeting": null, "translations": null},
		"cased-keys": {"Path": "cased-keys/v1", "TITLE": "Cased"},
		"bad-title": {"path": "bad-title/v1", "type": "guide", "title": 5, "description": "Kept",
			"targeting": {"match": {"urlPrefix": "/b"}}},
		"bad-description": {"path": "bad-description/v1", "type": "guide", "title": "Kept", "description": {"a": 1},
			"targeting": {"match": {"urlPrefix": "/c"}}},
		"targeting-string": {"path": "targeting-string/v1", "title": "T", "targeting": "x"},
		"targeting-number": {"path": "targeting-number/v1", "targeting": 5},
		"targeting-array": {"path": "targeting-array/v1", "targeting": []},
		"targeting-bool": {"path": "targeting-bool/v1", "targeting": true},
		"entry-number": 5,
		"entry-string": "x",
		"entry-array": [],
		"entry-bool": true,
		"entry-null": null,
		"path-missing": {"targeting": {"match": {"urlPrefix": "/d"}}},
		"path-null": {"path": null},
		"path-number": {"path": 5, "targeting": {"match": {"urlPrefix": "/e"}}},
		"path-array": {"path": ["p"]},
		"type-number": {"path": "type-number/v1", "type": 5, "targeting": {"match": {"urlPrefix": "/f"}}},
		"type-bool": {"path": "type-bool/v1", "type": false},
		"type-object": {"path": "type-object/v1", "type": {}}
	}`)

	var mu sync.Mutex
	var manifestRequests []string
	withFetcherOverride(t, func(_ context.Context, rawURL string, _ int64) ([]byte, error) {
		if rawURL == packageRepositoryURL {
			return payload, nil
		}
		mu.Lock()
		defer mu.Unlock()
		manifestRequests = append(manifestRequests, rawURL)
		return nil, errors.New("no manifest")
	})

	resp, _, err := fetchAndParsePackageRepository(context.Background(), packageRepositoryURL)
	if err != nil {
		t.Fatalf("err = %v", err)
	}

	targeted := func(match string) *PackageTargeting {
		return &PackageTargeting{Match: json.RawMessage(match)}
	}
	want := map[string]PackageEntry{
		"full": {ID: "full", Path: "full/v1", Type: "path", Title: "Full", Description: "All fields",
			Targeting: targeted(`{"and": [ {"urlPrefix": "/a"}, {"cohort": "beta"} ]}`), Translations: []string{"ja", "pt-BR"}},
		"null-fields": {ID: "null-fields", Path: "null-fields/v1"},
		"cased-keys":  {ID: "cased-keys", Path: "cased-keys/v1", Title: "Cased"},
		"bad-title": {ID: "bad-title", Path: "bad-title/v1", Type: "guide", Description: "Kept",
			Targeting: targeted(`{"urlPrefix": "/b"}`)},
		"bad-description": {ID: "bad-description", Path: "bad-description/v1", Type: "guide", Title: "Kept",
			Targeting: targeted(`{"urlPrefix": "/c"}`)},
		"targeting-string": {ID: "targeting-string", Path: "targeting-string/v1", Title: "T"},
		"targeting-number": {ID: "targeting-number", Path: "targeting-number/v1"},
		"targeting-array":  {ID: "targeting-array", Path: "targeting-array/v1"},
		"targeting-bool":   {ID: "targeting-bool", Path: "targeting-bool/v1"},
	}

	got := map[string]PackageEntry{}
	for _, entry := range resp.Packages {
		got[entry.ID] = entry
	}
	for id, entry := range got {
		if _, ok := want[id]; !ok {
			t.Errorf("%s: not skipped: %+v", id, entry)
		}
	}
	for id, entry := range want {
		if !reflect.DeepEqual(got[id], entry) {
			t.Errorf("%s: got %+v (targeting %+v), want %+v", id, got[id], got[id].Targeting, entry)
		}
		if entry.Targeting != nil {
			continue
		}
		body, err := json.Marshal(got[id])
		if err != nil {
			t.Fatalf("%s: marshal: %v", id, err)
		}
		if strings.Contains(string(body), `"targeting":`) {
			t.Errorf("%s: marshalled with targeting: %s", id, body)
		}
	}

	slices.Sort(manifestRequests)
	wantRequests := []string{
		"https://interactive-learning.grafana.net/packages/bad-description/v1/manifest.json",
		"https://interactive-learning.grafana.net/packages/bad-title/v1/manifest.json",
		"https://interactive-learning.grafana.net/packages/full/v1/manifest.json",
	}
	if !reflect.DeepEqual(manifestRequests, wantRequests) {
		t.Errorf("manifest requests = %v, want %v", manifestRequests, wantRequests)
	}
}

func TestFetchAndParsePackageRepository_RejectsNonObjectBody(t *testing.T) {
	for name, body := range map[string]string{
		"empty":     "",
		"not json":  "not-json",
		"truncated": `{"a": {"path": "a"}`,
		"array":     `[]`,
		"string":    `"x"`,
		"number":    `5`,
		"boolean":   `true`,
		"null":      `null`,
	} {
		t.Run(name, func(t *testing.T) {
			fetcher, _ := stubFetcher(t, []byte(body), nil)
			withFetcherOverride(t, fetcher)

			resp, _, err := fetchAndParsePackageRepository(context.Background(), packageRepositoryURL)
			if err == nil || resp != nil {
				t.Fatalf("resp = %+v, err = %v, want nil response and an error", resp, err)
			}
			if reason := classifyGuideProxyError(err).Reason; reason != "invalid-json" {
				t.Errorf("reason = %q, want invalid-json", reason)
			}
		})
	}
}
