package provider

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	authlib "github.com/grafana/authlib/types"
	sdkplugin "github.com/grafana/grafana-app-sdk/plugin"
	"github.com/grafana/grafana-pathfinder-app/pkg/resourceaccess"
	"github.com/grafana/grafana-pathfinder-app/pkg/services"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/stretchr/testify/require"
	"k8s.io/client-go/rest"
)

func TestCompletionAssignmentSyncMarksSatisfiedAssignmentAfterReturning(t *testing.T) {
	const base = "/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/default/"
	release := make(chan struct{})
	var releaseOnce sync.Once
	marked := make(chan string, 1)
	var historyReads atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == base+"assignments":
			<-release
			_, _ = w.Write([]byte(`{"metadata":{},"items":[{"metadata":{"name":"assigned","resourceVersion":"7"},"spec":{"userId":"user:1","lifecycle":"active","targetType":"guide","targetId":"first-dashboard","targetSource":"bundled"}},{"metadata":{"name":"other","resourceVersion":"8"},"spec":{"userId":"user:2","lifecycle":"active","targetType":"guide","targetId":"first-dashboard","targetSource":"bundled"}}]}`))
		case r.Method == http.MethodGet && r.URL.Path == base+"completionrecords":
			historyReads.Add(1)
			_, _ = w.Write([]byte(`{"metadata":{},"items":[]}`))
		case r.Method == http.MethodPut && r.URL.Path == base+"assignments/assigned/status":
			var body struct {
				Metadata struct {
					ResourceVersion string `json:"resourceVersion"`
				} `json:"metadata"`
				Status struct {
					Satisfied *bool `json:"satisfied"`
				} `json:"status"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Status.Satisfied == nil || !*body.Status.Satisfied {
				t.Errorf("status write did not mark satisfied: %+v %v", body, err)
			}
			marked <- body.Metadata.ResourceVersion
			_, _ = w.Write([]byte(`{"metadata":{"name":"assigned"}}`))
		default:
			t.Errorf("unexpected upstream request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(upstream.Close)
	t.Cleanup(func() { releaseOnce.Do(func() { close(release) }) })
	generator := sdkplugin.BuildClientGenerator(resourceaccess.BoundedConfig(rest.Config{Host: upstream.URL, APIPath: "/apis"}, 8*1024*1024))
	assignments, err := resourceaccess.NewAssignmentStore(generator)
	require.NoError(t, err)
	completions, err := resourceaccess.NewCompletionStore(generator)
	require.NoError(t, err)
	evaluator := func(ctx context.Context, _ string) *services.ObligationEvaluator {
		return &services.ObligationEvaluator{Context: ctx, Logger: log.DefaultLogger}
	}
	ctx := authlib.WithAuthInfo(context.Background(), completionIdentity{testIdentity{namespace: "default"}, "user:1"})
	just := services.CompletionRecord{UserID: "user:1", GuideID: "first-dashboard", GuideSource: "bundled", CompletedAt: "2026-12-01T00:00:00Z", CompletionPercent: 100}

	returned := make(chan struct{})
	go func() {
		completionAssignmentSync(assignments, completions, evaluator)(ctx, "default", just)
		close(returned)
	}()
	select {
	case <-returned:
	case <-time.After(5 * time.Second):
		t.Fatal("assignment sync blocked its caller on the assignment read")
	}
	releaseOnce.Do(func() { close(release) })
	select {
	case version := <-marked:
		require.Equal(t, "7", version)
	case <-time.After(10 * time.Second):
		t.Fatal("satisfied assignment was never marked")
	}
	require.EqualValues(t, 1, historyReads.Load())
}
