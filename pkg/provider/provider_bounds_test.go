package provider

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	authlib "github.com/grafana/authlib/types"
	"github.com/grafana/grafana-app-sdk/app"
	"github.com/grafana/grafana-app-sdk/resource"
	"github.com/grafana/grafana-pathfinder-app/pkg/services"
	"github.com/stretchr/testify/require"
	"k8s.io/client-go/rest"
)

func TestProviderTenantStoresRefuseOversizedAndRedirectedResponses(t *testing.T) {
	padding := strings.Repeat(" ", 8*1024*1024+1)
	for _, mode := range []string{"oversized", "redirect"} {
		t.Run(mode, func(t *testing.T) {
			services.ResetCompletionCache()
			t.Cleanup(services.ResetCompletionCache)
			var followed atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				body := []byte(`{"metadata":{},"items":[]}`)
				status := http.StatusOK
				if r.Method == http.MethodPost {
					body, _ = io.ReadAll(r.Body)
					status = http.StatusCreated
				}
				if strings.HasPrefix(r.URL.Path, "/followed/") {
					followed.Add(1)
				} else if mode == "redirect" {
					http.Redirect(w, r, "/followed"+r.URL.RequestURI(), http.StatusTemporaryRedirect)
					return
				} else {
					body = append(body, padding...)
				}
				w.WriteHeader(status)
				_, _ = w.Write(body)
			}))
			defer upstream.Close()
			application, err := newApp(app.Config{KubeConfig: rest.Config{Host: upstream.URL, APIPath: "/apis", WrapTransport: func(rt http.RoundTripper) http.RoundTripper { return rt }}}, nil, func() services.PathGuideSource { return nil }, nil)
			require.NoError(t, err)
			claims := base64.RawURLEncoding.EncodeToString([]byte(`{"sub":"user:1","namespace":"default","role":"Admin"}`))
			ctx := authlib.WithAuthInfo(context.Background(), adminIdentity{completionIdentity: completionIdentity{testIdentity{namespace: "default"}, "user:1"}, idToken: "header." + claims + ".signature"})
			call := func(method, path string, body []byte) *httptest.ResponseRecorder {
				w := httptest.NewRecorder()
				request := &app.CustomRouteRequest{Method: method, Path: "backend/" + path, URL: &url.URL{}, ResourceIdentifier: resource.FullIdentifier{Namespace: "default", Version: "v1alpha1"}}
				if body != nil {
					request.Body = io.NopCloser(bytes.NewReader(body))
				}
				require.NoError(t, application.CallCustomRoute(ctx, w, request))
				return w
			}
			reason := map[string]string{"oversized": "response-too-large", "redirect": "network-error"}[mode]

			completions := call(http.MethodGet, "completion-records/my", nil)
			require.Equal(t, http.StatusServiceUnavailable, completions.Code, completions.Body.String())
			require.Contains(t, completions.Body.String(), `"reason":"`+reason+`"`)

			assignments := call(http.MethodGet, "assignments/my", nil)
			require.Equal(t, http.StatusServiceUnavailable, assignments.Code, assignments.Body.String())
			require.Contains(t, assignments.Body.String(), "assignments-unavailable")

			insights := call(http.MethodGet, "learning-insights", nil)
			require.Equal(t, http.StatusOK, insights.Code, insights.Body.String())
			var report services.LearningInsightsResponse
			require.NoError(t, json.Unmarshal(insights.Body.Bytes(), &report))
			require.Equal(t, "partial", report.Completeness)
			require.Equal(t, []string{"completions-fetch-failed", "assignments-fetch-failed"}, report.Warnings)

			fact := sdkAttemptBody(100)
			delete(fact, "attemptId")
			raw, err := json.Marshal(fact)
			require.NoError(t, err)
			write := call(http.MethodPost, "completion-records", raw)
			require.Contains(t, []int{http.StatusBadGateway, http.StatusServiceUnavailable}, write.Code, write.Body.String())
			require.Contains(t, write.Body.String(), `"reason":"`+reason+`"`)

			require.Zero(t, followed.Load(), "a redirect target was fetched")
		})
	}
}
