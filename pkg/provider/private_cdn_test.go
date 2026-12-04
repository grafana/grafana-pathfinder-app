package provider

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	authlib "github.com/grafana/authlib/types"
	"github.com/grafana/grafana-app-sdk/app"
	"github.com/grafana/grafana-app-sdk/logging"
	sdkplugin "github.com/grafana/grafana-app-sdk/plugin"
	"github.com/grafana/grafana-app-sdk/resource"
	"github.com/stretchr/testify/require"
	"k8s.io/client-go/rest"
)

func privateCDNIdentity(namespace, subject, token string) context.Context {
	return authlib.WithAuthInfo(context.Background(), adminIdentity{
		completionIdentity: completionIdentity{testIdentity: testIdentity{namespace: namespace}, subject: subject},
		accessToken:        token,
	})
}

func privateCDNRequest(method, namespace, body string) *app.CustomRouteRequest {
	return &app.CustomRouteRequest{Method: method, URL: &url.URL{}, Body: io.NopCloser(strings.NewReader(body)), ResourceIdentifier: resource.FullIdentifier{Version: "v1alpha1", Namespace: namespace}}
}

func TestPrivateCDNDelegatesUsingSDKTransport(t *testing.T) {
	var exchanges, signed atomic.Int32
	exchange := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Namespace    string   `json:"namespace"`
			Audiences    []string `json:"audiences"`
			SubjectToken string   `json:"subjectToken"`
		}
		require.NoError(t, json.NewDecoder(r.Body).Decode(&input))
		require.Equal(t, "stacks-1", input.Namespace)
		require.Equal(t, []string{privateCDNAudience}, input.Audiences)
		require.Equal(t, "trusted-caller-token", input.SubjectToken)
		exchanges.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":{"token":"delegated-token"}}`)
	}))
	defer exchange.Close()
	signer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "Bearer delegated-token", r.Header.Get("Authorization"))
		require.Equal(t, "delegated-token", r.Header.Get("X-Access-Token"))
		require.Empty(t, r.Header.Get("Cookie"))
		require.Empty(t, r.Header.Get("X-Grafana-Id"))
		require.Equal(t, "/sign", r.URL.Path)
		body, err := io.ReadAll(r.Body)
		require.NoError(t, err)
		require.Equal(t, `{"guide":"`+privateCDNGuide+`","asset":"content.json"}`, string(body))
		signed.Add(1)
		_, _ = io.WriteString(w, `{"url":"https://interactive-learning-private.grafana-dev.net/test","source":"private-cdn"}`)
	}))
	defer signer.Close()
	t.Setenv("PATHFINDER_PRIVATE_CDN_NAMESPACE", "stacks-1")
	t.Setenv(sdkplugin.EnvVarAPIAccessCAPToken, "synthetic-cap")
	t.Setenv(sdkplugin.EnvVarAPIAccessTokenExchangeURL, exchange.URL)
	client, err := privateCDNFromEnvironment()
	require.NoError(t, err)
	client.baseURL = signer.URL
	w := httptest.NewRecorder()
	ctx := privateCDNIdentity("stacks-1", "user:one", "trusted-caller-token")
	req := privateCDNRequest("POST", "stacks-1", `{"guide":"synthetic-private-marker","Guide":"`+privateCDNGuide+`","asset":"content.json"}`)
	require.NoError(t, privateCDNHandler(client, "sign", nil)(ctx, w, req))
	require.Equal(t, 200, w.Code)
	require.EqualValues(t, 1, exchanges.Load())
	require.EqualValues(t, 1, signed.Load())
	require.NotContains(t, w.Body.String(), "delegated-token")
	require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
}

func TestPrivateCDNRejectsBeforeNetwork(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, subject, identityNamespace, routeNamespace, token, method, body, query string
		status                                                                       int
	}{
		{name: "anonymous", status: 401},
		{name: "no signed token", subject: "user:one", identityNamespace: "stacks-1", routeNamespace: "stacks-1", status: 403},
		{name: "service account", subject: "service-account:one", identityNamespace: "stacks-1", routeNamespace: "stacks-1", token: "trusted", status: 403},
		{name: "cross namespace", subject: "user:one", identityNamespace: "stacks-2", routeNamespace: "stacks-1", token: "trusted", status: 403},
		{name: "unconfigured stack", subject: "user:one", identityNamespace: "stacks-2", routeNamespace: "stacks-2", token: "trusted", status: 403},
		{name: "wildcard", subject: "user:one", identityNamespace: "*", routeNamespace: "*", token: "trusted", status: 403},
		{name: "wrong method", subject: "user:one", identityNamespace: "stacks-1", routeNamespace: "stacks-1", token: "trusted", method: "GET", status: 405},
		{name: "arbitrary guide", subject: "user:one", identityNamespace: "stacks-1", routeNamespace: "stacks-1", token: "trusted", method: "POST", body: `{"guide":"other","asset":"content.json"}`, status: 400},
		{name: "shared index", subject: "user:one", identityNamespace: "stacks-1", routeNamespace: "stacks-1", token: "trusted", method: "POST", body: `{"guide":"` + privateCDNGuide + `","asset":"repository.json"}`, status: 400},
		{name: "path traversal", subject: "user:one", identityNamespace: "stacks-1", routeNamespace: "stacks-1", token: "trusted", method: "POST", body: `{"guide":"` + privateCDNGuide + `","asset":"../content.json"}`, status: 400},
		{name: "body identity", subject: "user:one", identityNamespace: "stacks-1", routeNamespace: "stacks-1", token: "trusted", method: "POST", body: `{"guide":"` + privateCDNGuide + `","asset":"content.json","subject":"user:two"}`, status: 400},
		{name: "extra JSON", subject: "user:one", identityNamespace: "stacks-1", routeNamespace: "stacks-1", token: "trusted", method: "POST", body: `{"guide":"` + privateCDNGuide + `","asset":"content.json"}{}`, status: 400},
		{name: "oversized body", subject: "user:one", identityNamespace: "stacks-1", routeNamespace: "stacks-1", token: "trusted", method: "POST", body: strings.Repeat("x", 1025), status: 400},
		{name: "query override", subject: "user:one", identityNamespace: "stacks-1", routeNamespace: "stacks-1", token: "trusted", method: "POST", query: "namespace=stacks-2", status: 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			client := &privateCDNClient{namespace: "stacks-1"}
			ctx := context.Background()
			if tc.subject != "" {
				ctx = privateCDNIdentity(tc.identityNamespace, tc.subject, tc.token)
			}
			req := privateCDNRequest(tc.method, tc.routeNamespace, tc.body)
			req.URL.RawQuery = tc.query
			w := httptest.NewRecorder()
			require.NoError(t, privateCDNHandler(client, "sign", nil)(ctx, w, req))
			require.Equal(t, tc.status, w.Code)
			require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
		})
	}
}

func TestPrivateCDNUpstreamFailuresNeverFallBack(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name           string
		upstreamStatus int
		body           string
		want           int
	}{
		{"unauthorized", 401, "sensitive upstream error", 403},
		{"denied", 403, "sensitive upstream error", 403},
		{"missing", 404, "sensitive upstream error", 502},
		{"unavailable", 503, "sensitive upstream error", 502},
		{"rate limited", 429, "sensitive upstream error", 429},
		{"redirect", 302, "sensitive upstream error", 502},
		{"malformed response", 200, "sensitive upstream error", 502},
		{"oversized response", 200, strings.Repeat("x", 64*1024+1), 502},
		{"denied catalogue", 200, "[]", 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var requests atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				w.Header().Set("Location", "/unexpected-target")
				w.WriteHeader(tc.upstreamStatus)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer upstream.Close()
			client := &privateCDNClient{namespace: "stacks-1", baseURL: upstream.URL, httpClient: &http.Client{Timeout: time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
			w := httptest.NewRecorder()
			require.NoError(t, privateCDNHandler(client, "catalogue", nil)(privateCDNIdentity("stacks-1", "user:one", "trusted"), w, privateCDNRequest("GET", "stacks-1", "")))
			require.Equal(t, tc.want, w.Code)
			require.EqualValues(t, 1, requests.Load())
			require.Empty(t, w.Header().Get("Location"))
			require.NotContains(t, w.Body.String(), "sensitive")
		})
	}
}

func TestPrivateCDNDisabledRoutesAreRegistered(t *testing.T) {
	t.Setenv("PATHFINDER_PRIVATE_CDN_NAMESPACE", "")
	application, err := newApp(app.Config{KubeConfig: rest.Config{Host: "http://unused", WrapTransport: func(rt http.RoundTripper) http.RoundTripper { return rt }}}, nil, nil, nil)
	require.NoError(t, err)
	for _, tc := range []struct{ method, operation string }{{"GET", "catalogue"}, {"POST", "sign"}, {"GET", "identity"}} {
		t.Run(tc.operation, func(t *testing.T) {
			req := privateCDNRequest(tc.method, "stacks-1", "")
			req.Path = "backend/private-cdn/" + tc.operation
			w := httptest.NewRecorder()
			require.NoError(t, application.CallCustomRoute(privateCDNIdentity("stacks-1", "user:one", "trusted"), w, req))
			require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
			if tc.operation == "catalogue" {
				require.Equal(t, http.StatusOK, w.Code)
				require.JSONEq(t, `{"entries":[]}`, w.Body.String())
			} else {
				require.Equal(t, http.StatusServiceUnavailable, w.Code)
				require.Contains(t, w.Body.String(), "private-cdn-unavailable")
			}
		})
	}
}

func TestPrivateCDNDisabledCatalogueRejectsInvalidRequests(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, subject, identityNamespace, token, method, query string
		status                                                 int
	}{
		{name: "anonymous", status: http.StatusUnauthorized},
		{name: "cross namespace", subject: "user:one", identityNamespace: "stacks-2", token: "trusted", status: http.StatusForbidden},
		{name: "no delegation", subject: "user:one", identityNamespace: "stacks-1", status: http.StatusForbidden},
		{name: "service account", subject: "service-account:one", identityNamespace: "stacks-1", token: "trusted", status: http.StatusForbidden},
		{name: "wrong method", subject: "user:one", identityNamespace: "stacks-1", token: "trusted", method: "POST", status: http.StatusMethodNotAllowed},
		{name: "query override", subject: "user:one", identityNamespace: "stacks-1", token: "trusted", method: "GET", query: "namespace=stacks-2", status: http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			if tc.subject != "" {
				ctx = privateCDNIdentity(tc.identityNamespace, tc.subject, tc.token)
			}
			req := privateCDNRequest(tc.method, "stacks-1", "")
			req.URL.RawQuery = tc.query
			w := httptest.NewRecorder()
			require.NoError(t, privateCDNHandler(nil, "catalogue", nil)(ctx, w, req))
			require.Equal(t, tc.status, w.Code)
			require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
		})
	}
}

func TestPrivateCDNIdentityUsesVerifiedContext(t *testing.T) {
	t.Parallel()
	client := &privateCDNClient{namespace: "stacks-1"}
	w := httptest.NewRecorder()
	ctx := privateCDNIdentity("stacks-1", "user:one", "trusted-caller-token")
	req := privateCDNRequest("GET", "stacks-1", `{"subject":"user:two"}`)
	require.NoError(t, privateCDNHandler(client, "identity", nil)(ctx, w, req))
	require.Equal(t, 200, w.Code)
	require.JSONEq(t, `{"subject":"user:one","namespace":"stacks-1"}`, w.Body.String())
	require.NotContains(t, w.Body.String(), "trusted-caller-token")
	require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
}

func TestPrivateCDNReadsOperatorSDKEnvironment(t *testing.T) {
	t.Setenv("PATHFINDER_PRIVATE_CDN_NAMESPACE", "stacks-1")
	t.Setenv(sdkplugin.EnvVarAPIAccessCAPToken, "")
	t.Setenv(sdkplugin.EnvVarAPIAccessTokenExchangeURL, "")
	t.Setenv("API_ACCESS_CAP_TOKEN", "synthetic-legacy-cap")
	t.Setenv("API_ACCESS_TOKEN_EXCHANGE_URL", "http://exchange.invalid")
	client, err := privateCDNFromEnvironment()
	require.NoError(t, err)
	require.Equal(t, "http://pathfinder-private-cdn-signer.grafana-pathfinder-app.svc.cluster.local.:8080", client.baseURL)
	t.Setenv(sdkplugin.EnvVarAPIAccessCAPToken, "synthetic-prefixed-cap")
	require.Equal(t, "synthetic-prefixed-cap", privateCDNSDKEnv(sdkplugin.EnvVarAPIAccessCAPToken))
}

type privateCDNCountingTransport struct {
	requests int
}

func (transport *privateCDNCountingTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	transport.requests++
	payload := `{"source":"private-cdn"}`
	if req.URL.Path == "/catalogue" {
		payload = `[]`
	}
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(payload)), Header: make(http.Header)}, nil
}

func TestPrivateCDNRateLimit(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ operation, method, body string }{
		{"identity", "GET", ""},
		{"catalogue", "GET", ""},
		{"sign", "POST", `{"guide":"` + privateCDNGuide + `","asset":"content.json"}`},
	} {
		t.Run(tc.operation, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				transport := &privateCDNCountingTransport{}
				client := &privateCDNClient{namespace: "stacks-1", baseURL: "http://signer.invalid", httpClient: &http.Client{Transport: transport}}
				handler := privateCDNHandler(client, tc.operation, nil)
				call := func(namespace, subject string) *httptest.ResponseRecorder {
					t.Helper()
					w := httptest.NewRecorder()
					require.NoError(t, handler(privateCDNIdentity(namespace, subject, "trusted"), w, privateCDNRequest(tc.method, namespace, tc.body)))
					return w
				}
				for range 20 {
					require.Equal(t, http.StatusOK, call("stacks-1", "user:1").Code)
				}
				requests := transport.requests
				if tc.operation == "identity" {
					require.Zero(t, requests)
				} else {
					require.Equal(t, 20, requests)
				}
				limited := call("stacks-1", "user:1")
				require.Equal(t, http.StatusTooManyRequests, limited.Code)
				require.Equal(t, "1", limited.Header().Get("Retry-After"))
				require.Equal(t, "no-store", limited.Header().Get("Cache-Control"))
				require.JSONEq(t, `{"error":"rate-limited"}`, limited.Body.String())
				require.Equal(t, requests, transport.requests)
				require.Equal(t, http.StatusOK, call("stacks-1", "user:2").Code)
				require.Equal(t, http.StatusForbidden, call("stacks-2", "user:1").Code)
				client.namespace = "stacks-2"
				require.Equal(t, http.StatusOK, call("stacks-2", "user:1").Code)
				client.namespace = "stacks-1"
				require.Equal(t, http.StatusTooManyRequests, call("stacks-1", "user:1").Code)
				time.Sleep(time.Second)
				require.Equal(t, http.StatusOK, call("stacks-1", "user:1").Code)
				require.Equal(t, http.StatusTooManyRequests, call("stacks-1", "user:1").Code)
			})
		})
	}
}

func TestPrivateCDNFailureClassesExcludePrivateData(t *testing.T) {
	for _, tc := range []struct {
		name, class                          string
		exchangeStatus, signerStatus, status int
		unreachable                          bool
	}{
		{"exchange", "exchange-failed", 401, 200, 502, false},
		{"signer unauthorized", "signer-refused", 200, 401, 403, false},
		{"signer forbidden", "signer-refused", 200, 403, 403, false},
		{"signer connection", "signer-unreachable", 200, 200, 502, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			exchange := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.exchangeStatus)
				if tc.exchangeStatus == http.StatusOK {
					_, _ = io.WriteString(w, `{"data":{"token":"synthetic-private-token"}}`)
				} else {
					_, _ = io.WriteString(w, "synthetic-private-exchange-error")
				}
			}))
			defer exchange.Close()
			var signerRequests atomic.Int32
			signer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				signerRequests.Add(1)
				w.WriteHeader(tc.signerStatus)
				_, _ = io.WriteString(w, "synthetic-private-signer-error")
			}))
			defer signer.Close()
			if tc.unreachable {
				signer.Close()
			}
			t.Setenv("PATHFINDER_PRIVATE_CDN_NAMESPACE", "stacks-1")
			t.Setenv(sdkplugin.EnvVarAPIAccessCAPToken, "synthetic-private-cap")
			t.Setenv(sdkplugin.EnvVarAPIAccessTokenExchangeURL, exchange.URL)
			client, err := privateCDNFromEnvironment()
			require.NoError(t, err)
			client.baseURL = signer.URL
			var logs bytes.Buffer
			ctx := logging.Context(privateCDNIdentity("stacks-1", "user:1", "synthetic-private-caller"), logging.NewSLogLogger(slog.NewJSONHandler(&logs, nil)))
			w := httptest.NewRecorder()
			require.NoError(t, privateCDNHandler(client, "catalogue", nil)(ctx, w, privateCDNRequest("GET", "stacks-1", "")))
			require.Equal(t, tc.status, w.Code)
			var entry map[string]any
			require.NoError(t, json.Unmarshal(logs.Bytes(), &entry))
			require.Equal(t, tc.class, entry["class"])
			require.NotContains(t, logs.String()+w.Body.String(), "synthetic-private")
			require.NotContains(t, logs.String(), "http")
			if tc.exchangeStatus != http.StatusOK || tc.unreachable {
				require.Zero(t, signerRequests.Load())
			}
		})
	}
}

func TestPrivateCDNConfigurationFailurePreservesSDK(t *testing.T) {
	for _, namespace := range []string{"synthetic-invalid-namespace", "stacks-1"} {
		t.Run(namespace, func(t *testing.T) {
			t.Setenv("PATHFINDER_PRIVATE_CDN_NAMESPACE", namespace)
			for _, key := range []string{sdkplugin.EnvVarAPIAccessCAPToken, sdkplugin.EnvVarAPIAccessTokenExchangeURL, "API_ACCESS_CAP_TOKEN", "API_ACCESS_TOKEN_EXCHANGE_URL"} {
				t.Setenv(key, "")
			}
			var logs bytes.Buffer
			previous := logging.DefaultLogger
			logging.DefaultLogger = logging.NewSLogLogger(slog.NewJSONHandler(&logs, nil))
			t.Cleanup(func() { logging.DefaultLogger = previous })
			application, err := newApp(app.Config{KubeConfig: rest.Config{Host: "http://unused", WrapTransport: func(rt http.RoundTripper) http.RoundTripper { return rt }}}, nil, nil, nil)
			require.NoError(t, err)
			require.Contains(t, logs.String(), "private-cdn-configuration-invalid")
			require.NotContains(t, logs.String(), namespace)
			for _, tc := range []struct{ method, operation string }{{"GET", "catalogue"}, {"POST", "sign"}, {"GET", "identity"}} {
				req := privateCDNRequest(tc.method, "stacks-1", `{"guide":"`+privateCDNGuide+`","asset":"content.json"}`)
				req.Path = "backend/private-cdn/" + tc.operation
				for _, caller := range []struct {
					ctx    context.Context
					status int
				}{
					{privateCDNIdentity("stacks-1", "user:1", "synthetic-token"), http.StatusServiceUnavailable},
					{context.Background(), http.StatusUnauthorized},
					{privateCDNIdentity("stacks-2", "user:1", "synthetic-token"), http.StatusForbidden},
				} {
					w := httptest.NewRecorder()
					require.NoError(t, application.CallCustomRoute(caller.ctx, w, req))
					require.Equal(t, caller.status, w.Code, tc.operation)
				}
			}
			req := privateCDNRequest("GET", "stacks-1", "")
			req.Path = "backend/health"
			w := httptest.NewRecorder()
			require.NoError(t, application.CallCustomRoute(privateCDNIdentity("stacks-1", "user:1", "synthetic-token"), w, req))
			require.Equal(t, http.StatusOK, w.Code)
		})
	}
}

func TestPrivateCDNExchangeCacheSeparatesUsers(t *testing.T) {
	token := func(subject, nonce string) string {
		payload, err := json.Marshal(map[string]any{"sub": "access-policy:synthetic", "act": map[string]string{"sub": subject}, "jti": nonce, "exp": time.Now().Add(5 * time.Minute).Unix()})
		require.NoError(t, err)
		return base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"ES256","typ":"at+jwt"}`)) + "." + base64.RawURLEncoding.EncodeToString(payload) + ".c3ludGhldGlj"
	}
	callerTokens := []string{token("user:1", "first"), token("user:2", "second"), token("user:1", "rotated")}
	delegated := []string{token("user:1", "delegated-first"), token("user:2", "delegated-second")}
	var exchanges atomic.Int32
	exchange := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			SubjectToken string `json:"subjectToken"`
		}
		require.NoError(t, json.NewDecoder(r.Body).Decode(&input))
		index := int(exchanges.Add(1)) - 1
		require.Less(t, index, len(delegated))
		require.Equal(t, callerTokens[index], input.SubjectToken)
		require.NoError(t, json.NewEncoder(w).Encode(map[string]any{"data": map[string]string{"token": delegated[index]}}))
	}))
	defer exchange.Close()
	var requests atomic.Int32
	signer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		index := int(requests.Add(1)) - 1
		require.Equal(t, "Bearer "+delegated[[]int{0, 1, 0}[index]], r.Header.Get("Authorization"))
		_, _ = io.WriteString(w, `[]`)
	}))
	defer signer.Close()
	t.Setenv("PATHFINDER_PRIVATE_CDN_NAMESPACE", "stacks-1")
	t.Setenv(sdkplugin.EnvVarAPIAccessCAPToken, "synthetic-cap")
	t.Setenv(sdkplugin.EnvVarAPIAccessTokenExchangeURL, exchange.URL)
	client, err := privateCDNFromEnvironment()
	require.NoError(t, err)
	client.baseURL = signer.URL
	for index, subject := range []string{"user:1", "user:2", "user:1"} {
		w := httptest.NewRecorder()
		require.NoError(t, privateCDNHandler(client, "catalogue", nil)(privateCDNIdentity("stacks-1", subject, callerTokens[index]), w, privateCDNRequest("GET", "stacks-1", "")))
		require.Equal(t, http.StatusOK, w.Code)
	}
	require.EqualValues(t, 2, exchanges.Load())
	require.EqualValues(t, 3, requests.Load())
}

func TestPrivateCDNConfigurationFailsClosed(t *testing.T) {
	t.Setenv("PATHFINDER_PRIVATE_CDN_NAMESPACE", "")
	client, err := privateCDNFromEnvironment()
	require.NoError(t, err)
	require.Nil(t, client)
	t.Setenv("PATHFINDER_PRIVATE_CDN_NAMESPACE", "*")
	_, err = privateCDNFromEnvironment()
	require.Error(t, err)
	t.Setenv("PATHFINDER_PRIVATE_CDN_NAMESPACE", "stacks-1")
	t.Setenv(sdkplugin.EnvVarAPIAccessCAPToken, "")
	t.Setenv(sdkplugin.EnvVarAPIAccessTokenExchangeURL, "")
	t.Setenv("API_ACCESS_CAP_TOKEN", "")
	t.Setenv("API_ACCESS_TOKEN_EXCHANGE_URL", "")
	t.Setenv("GF_API_ACCESS_BEARER_TOKEN", "shared-token")
	_, err = privateCDNFromEnvironment()
	require.Error(t, err)
}
