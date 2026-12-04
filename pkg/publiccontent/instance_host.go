package publiccontent

import (
	"net/url"
	"strings"
	"sync/atomic"

	"github.com/grafana/grafana-plugin-sdk-go/config"
)

// instanceHost holds the Grafana instance's hostname from the app URL of the
// last v2 plugin call. Plugin v3 custom routes carry no Grafana config, so
// until a v2 call arrives the host is unknown.
type instanceHost struct{ host atomic.Pointer[string] }

// A plugin process serves one Grafana instance, so one record is enough.
var processInstanceHost instanceHost

func (h *instanceHost) Load() string {
	if p := h.host.Load(); p != nil {
		return *p
	}
	return ""
}

func (h *instanceHost) Record(cfg *config.GrafanaCfg) {
	if cfg == nil {
		return
	}
	appURL, err := cfg.AppURL()
	if err != nil {
		return
	}
	u, err := url.Parse(appURL)
	if err != nil || u.Hostname() == "" {
		return
	}
	host := strings.ToLower(u.Hostname())
	h.host.Store(&host)
}

func isDevInstanceHost(host string) bool {
	return strings.HasSuffix(host, ".grafana-dev.net")
}
