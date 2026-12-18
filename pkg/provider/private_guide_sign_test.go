package provider

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/grafana/grafana-app-sdk/app"
	"github.com/grafana/grafana-app-sdk/logging"
	"github.com/grafana/grafana-app-sdk/resource"
)

func TestPrivateGuideRoutesDistinguishDisabledFromInvalidConfiguration(t *testing.T) {
	for _, tc := range []struct {
		name            string
		baseURL         string
		keyID           string
		secret          string
		origin          string
		catalogueStatus int
	}{
		{name: "disabled", catalogueStatus: http.StatusOK},
		{name: "URL only", baseURL: "https://cdn.example.com", catalogueStatus: http.StatusServiceUnavailable},
		{name: "key ID only", keyID: "key1", catalogueStatus: http.StatusServiceUnavailable},
		{name: "key only", secret: strings.Repeat("a", 64), catalogueStatus: http.StatusServiceUnavailable},
		{name: "origin only", origin: "https://cdn.example.com", catalogueStatus: http.StatusServiceUnavailable},
		{name: "invalid origin", baseURL: "https://cdn.example.com", keyID: "key1", secret: strings.Repeat("a", 64), origin: "http://external.example", catalogueStatus: http.StatusServiceUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("GF_PLUGIN_PRIVATE_CDN_BASE_URL", tc.baseURL)
			t.Setenv("GF_PLUGIN_PRIVATE_CDN_KEY_ID", tc.keyID)
			t.Setenv("GF_PLUGIN_PRIVATE_CDN_SIGNING_KEY", tc.secret)
			t.Setenv("GF_PLUGIN_PRIVATE_CDN_ORIGIN_URL", tc.origin)
			if tc.catalogueStatus == http.StatusOK {
				signer, err := privateGuideSignConfig()
				if signer != nil || err != nil {
					t.Fatalf("disabled signer=%v error=%v", signer, err)
				}
			}
			cfg, upstreamRequests := recordingUpstream(t)
			application, err := newApp(app.Config{KubeConfig: cfg}, nil, nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			for _, route := range []struct {
				method string
				path   string
				status int
			}{
				{http.MethodGet, "/backend/private-guide-catalogue", tc.catalogueStatus},
				{http.MethodPost, "/backend/private-guide-sign", http.StatusServiceUnavailable},
			} {
				response, err := callRoute(application, callerIn("stacks-1"), "stacks-1", manifestRoute{route.method, route.path})
				if err != nil {
					t.Fatal(err)
				}
				if response.Code != route.status || response.Header().Get("Cache-Control") != "no-store" {
					t.Fatalf("%s status=%d body=%s", route.path, response.Code, response.Body.String())
				}
				if route.status == http.StatusOK && strings.TrimSpace(response.Body.String()) != `{"entries":[]}` {
					t.Fatalf("disabled catalogue=%s", response.Body.String())
				}
			}
			if upstreamRequests.Load() != 0 {
				t.Fatal("private routes reached App Platform")
			}
		})
	}
}

func TestPrivateGuideMissingKeyLogsAndFailsClosed(t *testing.T) {
	t.Setenv("GF_PLUGIN_PRIVATE_CDN_BASE_URL", "https://interactive-learning-private.grafana-dev.net")
	t.Setenv("GF_PLUGIN_PRIVATE_CDN_KEY_ID", "key1")
	t.Setenv("GF_PLUGIN_PRIVATE_CDN_SIGNING_KEY", "")
	t.Setenv("GF_PLUGIN_PRIVATE_CDN_ORIGIN_URL", "")

	var output bytes.Buffer
	previous := logging.DefaultLogger
	logging.DefaultLogger = logging.NewSLogLogger(slog.NewTextHandler(&output, nil))
	t.Cleanup(func() { logging.DefaultLogger = previous })
	if _, err := appConfig(app.Config{}, nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(output.String(), "private guide signing configuration rejected") || !strings.Contains(output.String(), "private CDN signing key is absent") {
		t.Fatalf("missing key was not logged: %s", output.String())
	}

	signer, configErr := privateGuideSignConfig()
	if signer != nil || configErr == nil {
		t.Fatalf("signer=%v error=%v", signer, configErr)
	}
	catalogue, err := privateGuideCatalogueConfig(signer)
	if err != nil || catalogue != nil {
		t.Fatalf("catalogue=%v error=%v", catalogue, err)
	}
	ctx := guideCaller("user:1", "stacks-1", "jack@grafana.com", "verified-token", true)
	for _, tc := range []struct {
		name    string
		handler func(context.Context, app.CustomRouteResponseWriter, *app.CustomRouteRequest) error
		method  string
	}{
		{name: "catalogue", handler: privateGuideCatalogueHandler(catalogue, errors.Join(configErr, err)), method: http.MethodGet},
		{name: "sign", handler: privateGuideSignHandler(catalogue, errors.Join(configErr, err), signer), method: http.MethodPost},
	} {
		t.Run(tc.name, func(t *testing.T) {
			response := httptest.NewRecorder()
			request := &app.CustomRouteRequest{Method: tc.method, Body: io.NopCloser(strings.NewReader(`{"guide":"guide-a"}`)), ResourceIdentifier: resource.FullIdentifier{Namespace: "stacks-1"}}
			if err := tc.handler(ctx, response, request); err != nil {
				t.Fatal(err)
			}
			if response.Code != http.StatusServiceUnavailable || strings.Contains(response.Body.String(), "https://") {
				t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
			}
		})
	}
}

func TestPrivateGuideSignRequiresVerifiedEmailAndListedGuide(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/packages/catalogue.json" || r.URL.Query().Get("s") == "" {
			t.Errorf("unexpected catalogue request path=%s", r.URL.Path)
		}
		_, _ = w.Write([]byte(`[{"id":"guide-a","title":"Guide A"}]`))
	}))
	defer upstream.Close()
	signer := &privateGuideSigner{baseURL: upstream.URL, keyID: "local-v1", secret: []byte(strings.Repeat("a", 64)), now: func() time.Time { return time.Unix(2000000000, 0) }}
	catalogue, err := privateGuideCatalogueConfig(signer)
	if err != nil {
		t.Fatal(err)
	}
	handler := privateGuideSignHandler(catalogue, nil, signer)
	for _, tc := range []struct {
		name      string
		ctx       context.Context
		namespace string
		body      string
		status    int
	}{
		{name: "allowed", ctx: guideCaller("user:1", "stacks-1", "jack@grafana.com", "verified-token", true), namespace: "stacks-1", body: `{"guide":"guide-a"}`, status: http.StatusOK},
		{name: "other stack allowed", ctx: guideCaller("user:1", "stacks-2", "jack@grafana.com", "verified-token", true), namespace: "stacks-2", body: `{"guide":"guide-a"}`, status: http.StatusOK},
		{name: "non-admin allowed", ctx: guideCaller("user:2", "stacks-1", "viewer@grafana.com", "verified-token", true), namespace: "stacks-1", body: `{"guide":"guide-a"}`, status: http.StatusOK},
		{name: "external denied", ctx: guideCaller("user:2", "stacks-1", "viewer@example.com", "verified-token", true), namespace: "stacks-1", body: `{"guide":"guide-a"}`, status: http.StatusForbidden},
		{name: "unverified email denied", ctx: guideCaller("user:2", "stacks-1", "viewer@grafana.com", "verified-token", false), namespace: "stacks-1", body: `{"guide":"guide-a"}`, status: http.StatusForbidden},
		{name: "unlisted denied", ctx: guideCaller("user:1", "stacks-1", "jack@grafana.com", "verified-token", true), namespace: "stacks-1", body: `{"guide":"guide-b"}`, status: http.StatusForbidden},
		{name: "mismatched route denied", ctx: guideCaller("user:1", "stacks-2", "jack@grafana.com", "verified-token", true), namespace: "stacks-1", body: `{"guide":"guide-a"}`, status: http.StatusForbidden},
		{name: "unauthenticated denied", ctx: context.Background(), namespace: "stacks-1", body: `{"guide":"guide-a"}`, status: http.StatusForbidden},
		{name: "unknown request fields denied", ctx: guideCaller("user:1", "stacks-1", "jack@grafana.com", "verified-token", true), namespace: "stacks-1", body: `{"guide":"guide-a","permission":true}`, status: http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			request := &app.CustomRouteRequest{Method: http.MethodPost, Body: io.NopCloser(strings.NewReader(tc.body)), ResourceIdentifier: resource.FullIdentifier{Namespace: tc.namespace}}
			if err := handler(tc.ctx, recorder, request); err != nil {
				t.Fatal(err)
			}
			if recorder.Code != tc.status {
				t.Fatalf("status=%d body=%s", recorder.Code, recorder.Body.String())
			}
			if recorder.Code != http.StatusOK {
				if strings.Contains(recorder.Body.String(), upstream.URL) {
					t.Fatal("denial leaked a signed URL")
				}
				return
			}
			var result struct {
				URL       string `json:"url"`
				ExpiresAt int64  `json:"expiresAt"`
			}
			if err := json.Unmarshal(recorder.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			parsed, err := url.Parse(result.URL)
			if err != nil || parsed.Path != "/internal/packages/guide-a/content.json" || result.ExpiresAt != 2000000055 || parsed.Query().Get("s") == "" {
				t.Fatalf("invalid signed URL path=%q expires=%d error=%v", parsed.Path, result.ExpiresAt, err)
			}
		})
	}
}

func TestPrivateGuideCatalogueUsesInternalOrigin(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/packages/catalogue.json" || r.URL.Query().Get("s") == "" || r.Header.Get("Authorization") != "" || r.Header.Get("X-Access-Token") != "" {
			t.Errorf("invalid origin request path=%s", r.URL.Path)
		}
		_, _ = w.Write([]byte(`[{"id":"guide-a","title":"Guide A"}]`))
	}))
	defer origin.Close()
	t.Setenv("GF_PLUGIN_PRIVATE_CDN_ORIGIN_URL", origin.URL)
	signer := &privateGuideSigner{baseURL: "http://localhost:8765", keyID: "local-v1", secret: []byte(strings.Repeat("a", 64)), now: time.Now}
	catalogue, err := privateGuideCatalogueConfig(signer)
	if err != nil {
		t.Fatal(err)
	}
	guides, err := catalogue.load(context.Background())
	if err != nil || len(guides) != 1 || guides[0].ID != "guide-a" {
		t.Fatalf("guides=%v error=%v", guides, err)
	}
	link, _ := signer.sign(guides[0].ID)
	if !strings.HasPrefix(link, "http://localhost:8765/internal/packages/guide-a/") {
		t.Fatalf("browser link=%s", link)
	}
	t.Setenv("GF_PLUGIN_PRIVATE_CDN_ORIGIN_URL", "http://external.example")
	if _, err := privateGuideCatalogueConfig(signer); err == nil {
		t.Fatal("insecure remote HTTP origin accepted")
	}
}

func TestPrivateGuideCatalogueTracksCDNAndFailsClosed(t *testing.T) {
	body := `[{"id":"guide-a","title":"Guide A"}]`
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/packages/catalogue.json" || r.URL.Query().Get("s") == "" {
			t.Errorf("unexpected catalogue request path=%s", r.URL.Path)
		}
		_, _ = w.Write([]byte(body))
	}))
	defer upstream.Close()
	signer := &privateGuideSigner{baseURL: upstream.URL, keyID: "local-v1", secret: []byte(strings.Repeat("a", 64)), now: time.Now}
	catalogue, err := privateGuideCatalogueConfig(signer)
	if err != nil {
		t.Fatal(err)
	}
	ctx := guideCaller("user:1", "stacks-1", "jack@grafana.com", "verified-token", true)
	list := privateGuideCatalogueHandler(catalogue, nil)
	sign := privateGuideSignHandler(catalogue, nil, signer)
	request := func(handler func(context.Context, app.CustomRouteResponseWriter, *app.CustomRouteRequest) error, method, guide string) *httptest.ResponseRecorder {
		t.Helper()
		recorder := httptest.NewRecorder()
		if err := handler(ctx, recorder, &app.CustomRouteRequest{Method: method, Body: io.NopCloser(strings.NewReader(`{"guide":"` + guide + `"}`)), ResourceIdentifier: resource.FullIdentifier{Namespace: "stacks-1"}}); err != nil {
			t.Fatal(err)
		}
		return recorder
	}
	if got := request(sign, http.MethodPost, "guide-b"); got.Code != http.StatusForbidden {
		t.Fatalf("not yet published status=%d", got.Code)
	}
	body = `[{"id":"guide-a","title":"Guide A"},{"id":"guide-b","title":"Guide B"}]`
	if got := request(list, http.MethodGet, ""); got.Code != http.StatusOK || !strings.Contains(got.Body.String(), `"guide-b"`) {
		t.Fatalf("new guide catalogue status=%d body=%s", got.Code, got.Body.String())
	}
	if got := request(sign, http.MethodPost, "guide-b"); got.Code != http.StatusOK {
		t.Fatalf("new guide signing status=%d body=%s", got.Code, got.Body.String())
	}
	body = `[{"id":"guide-a","title":"Guide A"}]`
	if got := request(sign, http.MethodPost, "guide-b"); got.Code != http.StatusForbidden {
		t.Fatalf("removed guide status=%d", got.Code)
	}
	for _, invalid := range []string{`{}`, `[{"id":"guide-a","title":"A"},{"id":"guide-a","title":"B"}]`, `[{"id":"../secret","title":"Secret"}]`, `[{"id":"guide-a","title":"Guide A","unknown":true}]`, strings.Repeat("a", 32769)} {
		body = invalid
		if got := request(list, http.MethodGet, ""); got.Code != http.StatusServiceUnavailable {
			t.Fatalf("invalid catalogue status=%d body=%s", got.Code, got.Body.String())
		}
		if got := request(sign, http.MethodPost, "guide-a"); got.Code != http.StatusServiceUnavailable || strings.Contains(got.Body.String(), upstream.URL) {
			t.Fatalf("invalid catalogue status=%d body=%s", got.Code, got.Body.String())
		}
	}
	upstream.Close()
	if got := request(list, http.MethodGet, ""); got.Code != http.StatusServiceUnavailable {
		t.Fatalf("unavailable CDN catalogue status=%d body=%s", got.Code, got.Body.String())
	}
	if got := request(sign, http.MethodPost, "guide-a"); got.Code != http.StatusServiceUnavailable {
		t.Fatalf("unavailable CDN status=%d body=%s", got.Code, got.Body.String())
	}
}

func TestPrivateGuideRoutesLimitEachCallerBeforeCDNReads(t *testing.T) {
	var reads int
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		reads++
		_, _ = w.Write([]byte(`[{"id":"guide-a","title":"Guide A"}]`))
	}))
	defer upstream.Close()
	signer := &privateGuideSigner{baseURL: upstream.URL, keyID: "local-v1", secret: []byte(strings.Repeat("a", 64)), now: time.Now}
	catalogue, err := privateGuideCatalogueConfig(signer)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name    string
		handler func(context.Context, app.CustomRouteResponseWriter, *app.CustomRouteRequest) error
		method  string
		body    string
	}{
		{name: "catalogue", handler: privateGuideCatalogueHandler(catalogue, nil), method: http.MethodGet},
		{name: "sign", handler: privateGuideSignHandler(catalogue, nil, signer), method: http.MethodPost, body: `{"guide":"guide-a"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before := reads
			call := func(subject, namespace string) *httptest.ResponseRecorder {
				t.Helper()
				recorder := httptest.NewRecorder()
				ctx := guideCaller(subject, namespace, "jack@grafana.com", "verified-token", true)
				req := &app.CustomRouteRequest{Method: tc.method, Body: io.NopCloser(strings.NewReader(tc.body)), ResourceIdentifier: resource.FullIdentifier{Namespace: namespace}}
				if err := tc.handler(ctx, recorder, req); err != nil {
					t.Fatal(err)
				}
				return recorder
			}
			for i := 0; i < 20; i++ {
				if got := call("user:1", "stacks-1"); got.Code != http.StatusOK {
					t.Fatalf("request %d status=%d body=%s", i, got.Code, got.Body.String())
				}
			}
			if got := call("user:1", "stacks-1"); got.Code != http.StatusTooManyRequests || got.Header().Get("Retry-After") == "" {
				t.Fatalf("limit status=%d retry=%q", got.Code, got.Header().Get("Retry-After"))
			}
			if reads-before != 20 {
				t.Fatalf("CDN reads=%d, want 20", reads-before)
			}
			for _, caller := range []struct{ subject, namespace string }{{"user:2", "stacks-1"}, {"user:1", "stacks-2"}} {
				if got := call(caller.subject, caller.namespace); got.Code != http.StatusOK {
					t.Fatalf("other caller status=%d body=%s", got.Code, got.Body.String())
				}
			}
		})
	}
}

func TestPrivateGuideCatalogueUsesSamePolicy(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`[{"id":"guide-a","title":"Guide A"}]`))
	}))
	defer upstream.Close()
	signer := &privateGuideSigner{baseURL: upstream.URL, keyID: "local-v1", secret: []byte(strings.Repeat("a", 64)), now: time.Now}
	catalogue, err := privateGuideCatalogueConfig(signer)
	if err != nil {
		t.Fatal(err)
	}
	handler := privateGuideCatalogueHandler(catalogue, nil)
	for _, tc := range []struct {
		name      string
		ctx       context.Context
		namespace string
		status    int
		entries   int
	}{
		{name: "verified user", ctx: guideCaller("user:1", "stacks-1", "jack@grafana.com", "verified-token", true), namespace: "stacks-1", status: http.StatusOK, entries: 1},
		{name: "other stack", ctx: guideCaller("user:1", "stacks-2", "jack@grafana.com", "verified-token", true), namespace: "stacks-2", status: http.StatusOK, entries: 1},
		{name: "external user", ctx: guideCaller("user:2", "stacks-1", "jack@example.com", "verified-token", true), namespace: "stacks-1", status: http.StatusOK},
		{name: "unverified email", ctx: guideCaller("user:1", "stacks-1", "jack@grafana.com", "verified-token", false), namespace: "stacks-1", status: http.StatusOK},
		{name: "wrong namespace", ctx: guideCaller("user:1", "stacks-2", "jack@grafana.com", "verified-token", true), namespace: "stacks-1", status: http.StatusForbidden},
		{name: "no identity", ctx: context.Background(), namespace: "stacks-1", status: http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			request := &app.CustomRouteRequest{Method: http.MethodGet, ResourceIdentifier: resource.FullIdentifier{Namespace: tc.namespace}}
			if err := handler(tc.ctx, recorder, request); err != nil {
				t.Fatal(err)
			}
			if recorder.Code != tc.status || recorder.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("status=%d cache=%q body=%s", recorder.Code, recorder.Header().Get("Cache-Control"), recorder.Body.String())
			}
			if recorder.Code != http.StatusOK {
				return
			}
			var result struct {
				Entries []privateGuideEntry `json:"entries"`
			}
			if err := json.Unmarshal(recorder.Body.Bytes(), &result); err != nil || result.Entries == nil || len(result.Entries) != tc.entries {
				t.Fatalf("entries=%v error=%v", result.Entries, err)
			}
		})
	}
}
