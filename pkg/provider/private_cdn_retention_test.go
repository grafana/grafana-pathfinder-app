package provider

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"sync/atomic"
	"testing"
	"time"

	authlib "github.com/grafana/authlib/types"
	"github.com/grafana/grafana-app-sdk/app"
	"github.com/grafana/grafana-app-sdk/resource"
	"github.com/grafana/grafana-pathfinder-app/pkg/services"
	"github.com/stretchr/testify/require"
	"k8s.io/client-go/rest"
)

func TestPrivateCDNCompletionRetentionAndAdminReporting(t *testing.T) {
	fixture, err := os.ReadFile("../../src/test-utils/private-cdn-retention.json")
	require.NoError(t, err)
	var privateFields map[string]string
	require.NoError(t, json.Unmarshal(fixture, &privateFields))
	require.Len(t, privateFields, 4)

	store := newFakeAttemptStore()
	writer := completionWriteHandler(store, func(context.Context, string, services.CompletionRecord) {})
	body := sdkAttemptBody(100)
	body["guideSource"] = "private-cdn"
	body["guideId"] = "synthetic-private-guide"
	body["guideTitle"] = "Approved reporting title"
	body["completedAt"] = time.Now().UTC().Add(-24 * time.Hour).Format(time.RFC3339)
	for key, value := range privateFields {
		body[key] = value
	}
	for _, status := range []int{http.StatusCreated, http.StatusOK} {
		response := sdkWrite(t, writer, "user:1", "default", body)
		require.Equal(t, status, response.Code, response.Body.String())
	}
	require.Len(t, store.objects, 1)
	stored := store.objects[services.CompletionAttemptRecordName("user:1", "attempt-1")]
	encoded, err := json.Marshal(stored)
	require.NoError(t, err)
	for _, marker := range privateFields {
		require.NotContains(t, string(encoded), marker)
	}
	spec := stored["spec"].(map[string]any)
	require.Equal(t, "synthetic-private-guide", spec["guideId"])
	require.Equal(t, "Approved reporting title", spec["guideTitle"])
	require.Equal(t, "private-cdn", spec["guideSource"])
	require.Equal(t, "default", spec["stackNamespace"])

	var reads atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reads.Add(1)
		w.Header().Set("Content-Type", "application/json")
		items := []map[string]any{}
		switch r.URL.Path {
		case "/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/default/completionrecords":
			items = append(items, stored)
		case "/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/default/assignments":
		default:
			t.Errorf("unexpected resource read: %s", r.URL.Path)
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if err := json.NewEncoder(w).Encode(map[string]any{"metadata": map[string]any{}, "items": items}); err != nil {
			t.Error(err)
		}
	}))
	defer upstream.Close()
	application, err := newApp(app.Config{KubeConfig: rest.Config{
		Host: upstream.URL, APIPath: "/apis", WrapTransport: func(rt http.RoundTripper) http.RoundTripper { return rt },
	}}, nil, func() services.PathGuideSource { return nil }, nil)
	require.NoError(t, err)

	for _, tc := range []struct {
		name, role, callerNamespace, routeNamespace string
		status                                      int
	}{
		{"admin without a private guide grant", "Admin", "default", "default", http.StatusOK},
		{"viewer after admin read", "Viewer", "default", "default", http.StatusForbidden},
		{"editor", "Editor", "default", "default", http.StatusForbidden},
		{"foreign admin", "Admin", "other", "default", http.StatusForbidden},
		{"foreign route", "Admin", "default", "other", http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			claims, err := json.Marshal(map[string]string{"sub": "user:1", "namespace": tc.callerNamespace, "role": tc.role})
			require.NoError(t, err)
			identity := adminIdentity{
				completionIdentity: completionIdentity{testIdentity: testIdentity{namespace: tc.callerNamespace}, subject: "user:1"},
				idToken:            "header." + base64.RawURLEncoding.EncodeToString(claims) + ".signature",
			}
			query, err := url.Parse("/?namespace=other")
			require.NoError(t, err)
			response := httptest.NewRecorder()
			before := reads.Load()
			err = application.CallCustomRoute(authlib.WithAuthInfo(context.Background(), identity), response, &app.CustomRouteRequest{
				Method: http.MethodGet, Path: "backend/learning-insights", URL: query,
				ResourceIdentifier: resource.FullIdentifier{Namespace: tc.routeNamespace, Version: "v1alpha1"},
				Headers:            http.Header{"X-Grafana-Role": []string{"Admin"}},
			})
			require.NoError(t, err)
			require.Equal(t, tc.status, response.Code, response.Body.String())
			require.Equal(t, "no-store", response.Header().Get("Cache-Control"))
			for _, marker := range privateFields {
				require.NotContains(t, response.Body.String(), marker)
			}
			if tc.status != http.StatusOK {
				require.Equal(t, before, reads.Load())
				require.NotContains(t, response.Body.String(), "Approved reporting title")
				require.NotContains(t, response.Body.String(), "synthetic-private-guide")
				return
			}
			require.Equal(t, before+2, reads.Load())
			var report services.LearningInsightsResponse
			require.NoError(t, json.Unmarshal(response.Body.Bytes(), &report))
			require.Len(t, report.Completions, 1)
			require.Equal(t, "synthetic-private-guide", report.Completions[0].GuideID)
			require.Equal(t, "Approved reporting title", report.Completions[0].GuideTitle)
			require.Equal(t, "private-cdn", report.Completions[0].GuideSource)
		})
	}
}
