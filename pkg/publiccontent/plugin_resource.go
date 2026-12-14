package publiccontent

import (
	"context"
	"net/http"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/instancemgmt"
	"github.com/grafana/grafana-plugin-sdk-go/backend/resource/httpadapter"
	"github.com/grafana/grafana-plugin-sdk-go/config"
)

type publicFeedInstance struct {
	backend.CallResourceHandler
	host *instanceHost
}

func (i publicFeedInstance) CallResource(ctx context.Context, req *backend.CallResourceRequest, sender backend.CallResourceResponseSender) error {
	i.host.Record(req.PluginContext.GrafanaConfig)
	return i.CallResourceHandler.CallResource(ctx, req, sender)
}

func (i publicFeedInstance) CheckHealth(_ context.Context, req *backend.CheckHealthRequest) (*backend.CheckHealthResult, error) {
	i.host.Record(req.PluginContext.GrafanaConfig)
	return &backend.CheckHealthResult{Status: backend.HealthStatusOk, Message: "ok"}, nil
}

// The public feed is available even on Grafana installations without SDK registration.
// Its v2 calls are also the only ones that carry the instance's app URL.
func NewPublicFeedInstance(ctx context.Context, _ backend.AppInstanceSettings) (instancemgmt.Instance, error) {
	processInstanceHost.Record(config.GrafanaConfigFromContext(ctx))
	mux := http.NewServeMux()
	mux.HandleFunc("/package-recommendations", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		body, available, err := ReadRecommendations(r.Context())
		w.Header().Set("Content-Type", "application/json")
		if err != nil {
			http.Error(w, "could not encode package index", http.StatusInternalServerError)
			return
		}
		if !available {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
		_, _ = w.Write(body)
	})
	return publicFeedInstance{CallResourceHandler: httpadapter.New(mux), host: &processInstanceHost}, nil
}
