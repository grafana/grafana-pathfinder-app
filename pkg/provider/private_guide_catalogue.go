package provider

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"time"

	authlib "github.com/grafana/authlib/types"
	"github.com/grafana/grafana-app-sdk/app"
	"github.com/grafana/grafana-app-sdk/simple"
	"github.com/grafana/grafana-pathfinder-app/pkg/services"
)

type privateGuideEntry struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Source string `json:"source"`
}

type privateGuideCatalogue struct {
	origin *url.URL
	client *http.Client
	signer *privateGuideSigner
}

var privateGuideID = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,127}$`)

func privateGuideCatalogueConfig(signer *privateGuideSigner) (*privateGuideCatalogue, error) {
	if signer == nil {
		return nil, nil
	}
	originURL := os.Getenv("GF_PLUGIN_PRIVATE_CDN_ORIGIN_URL")
	if originURL == "" {
		originURL = signer.baseURL
	}
	origin, err := url.Parse(originURL)
	if err != nil || origin.Hostname() == "" || origin.User != nil || origin.Path != "" || origin.RawQuery != "" || origin.Fragment != "" {
		return nil, errors.New("invalid private CDN origin URL")
	}
	browser, _ := url.Parse(signer.baseURL)
	localDemo := browser.Scheme == "http" && (browser.Hostname() == "localhost" || net.ParseIP(browser.Hostname()) != nil && net.ParseIP(browser.Hostname()).IsLoopback())
	ip := net.ParseIP(origin.Hostname())
	localHTTP := origin.Scheme == "http" && (origin.Hostname() == "localhost" || ip != nil && ip.IsLoopback() || localDemo && origin.Hostname() == "private-cdn")
	if origin.Scheme != "https" && !localHTTP {
		return nil, errors.New("private CDN origin must use HTTPS or local HTTP")
	}
	return &privateGuideCatalogue{
		origin: origin,
		signer: signer,
		client: &http.Client{Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}, nil
}

func (c *privateGuideCatalogue) load(ctx context.Context) ([]privateGuideEntry, error) {
	signedURL, _ := c.signer.signedPath("/internal/packages/catalogue.json")
	requestURL, _ := url.Parse(signedURL)
	requestURL.Scheme = c.origin.Scheme
	requestURL.Host = c.origin.Host
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, requestURL.String(), nil)
	if err != nil {
		return nil, errors.New("invalid private CDN catalogue request")
	}
	response, err := c.client.Do(request)
	if err != nil {
		return nil, errors.New("private CDN catalogue request failed")
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return nil, errors.New("private CDN catalogue unavailable")
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, 32769))
	if err != nil || len(body) > 32768 {
		return nil, errors.New("private CDN catalogue exceeds size limit")
	}
	var guides []privateGuideEntry
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&guides); err != nil || decoder.Decode(new(any)) != io.EOF || guides == nil {
		return nil, errors.New("invalid private CDN catalogue")
	}
	seen := map[string]bool{}
	for _, guide := range guides {
		if !privateGuideID.MatchString(guide.ID) || guide.Title == "" || (guide.Source != "" && guide.Source != "private-cdn") || seen[guide.ID] {
			return nil, errors.New("invalid private CDN catalogue")
		}
		seen[guide.ID] = true
	}
	return guides, nil
}

func privateGuideCatalogueHandler(catalogue *privateGuideCatalogue, initErr error) simple.AppCustomRouteHandler {
	limiter := services.NewUserRateLimiter(20, 1, time.Now)
	return func(ctx context.Context, w app.CustomRouteResponseWriter, req *app.CustomRouteRequest) error {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		namespace, err := callerNamespace(ctx, req.ResourceIdentifier.Namespace)
		if err != nil {
			w.WriteHeader(http.StatusForbidden)
			return json.NewEncoder(w).Encode(map[string]string{"error": "identity-unavailable"})
		}
		if req.Method != http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return nil
		}
		if req.URL != nil && (req.URL.RawQuery != "" || req.URL.RawPath != "") {
			w.WriteHeader(http.StatusBadRequest)
			return nil
		}
		if !privateGuideEmailAllowed(ctx, namespace) || catalogue == nil && initErr == nil {
			return json.NewEncoder(w).Encode(map[string]any{"entries": []privateGuideEntry{}})
		}
		identity, _ := authlib.AuthInfoFrom(ctx)
		if allowed, retry := limiter.Allow(namespace + "\x00" + identity.GetSubject()); !allowed {
			w.Header().Set("Retry-After", strconv.Itoa(max(1, int(math.Ceil(retry.Seconds())))))
			w.WriteHeader(http.StatusTooManyRequests)
			return json.NewEncoder(w).Encode(map[string]string{"error": "rate-limited"})
		}
		if initErr != nil || catalogue == nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return json.NewEncoder(w).Encode(map[string]string{"error": "catalogue-unavailable"})
		}
		guides, err := catalogue.load(ctx)
		if err != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return json.NewEncoder(w).Encode(map[string]string{"error": "catalogue-unavailable"})
		}
		entries := make([]privateGuideEntry, 0, len(guides))
		for _, guide := range guides {
			guide.Source = "private-cdn"
			entries = append(entries, guide)
		}
		return json.NewEncoder(w).Encode(map[string]any{"entries": entries})
	}
}
