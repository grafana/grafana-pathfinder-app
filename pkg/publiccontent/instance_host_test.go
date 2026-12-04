package publiccontent

import (
	"context"
	"net/http"
	"net/url"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/config"

	"github.com/grafana/grafana-pathfinder-app/pkg/achievements"
)

const (
	prodArtBase = "https://interactive-learning.grafana.net/achievements/art/"
	devArtBase  = "https://interactive-learning.grafana-dev.net/achievements/art/"
)

func appURLConfig(appURL string) *config.GrafanaCfg {
	return config.NewGrafanaCfg(map[string]string{config.AppURL: appURL})
}

// cdnPair serves the test bundle from two TLS servers standing in for the prod and dev CDNs.
func cdnPair(t *testing.T, host *instanceHost) (*cdnDefinitions, *definitionsCDN, *definitionsCDN) {
	t.Helper()
	prod, dev := newDefinitionsCDN(t), newDefinitionsCDN(t)
	allowed := map[string]struct{}{}
	for _, cdn := range []*definitionsCDN{prod, dev} {
		u, _ := url.Parse(cdn.server.URL)
		allowed[u.Hostname()] = struct{}{}
	}
	definitions, err := newCDNDefinitions(prod.server.URL+"/", dev.server.URL+"/", host, allowed, prod.server.Client())
	if err != nil {
		t.Fatal(err)
	}
	return definitions, prod, dev
}

func TestCDNDefinitions_PicksTheDevCDNOnlyForAGrafanaDevHost(t *testing.T) {
	for _, tc := range []struct {
		name, appURL string
		dev          bool
	}{
		{"dev stack", "https://mystack.grafana-dev.net/", true},
		{"dev stack, upper case and port", "https://MyStack.Grafana-Dev.Net:443/grafana", true},
		{"prod stack", "https://mystack.grafana.net/", false},
		{"ops stack", "https://mystack.grafana-ops.net/", false},
		{"look-alike host", "https://mystack.grafana-dev.net.evil.example/", false},
		{"bare dev apex", "https://grafana-dev.net/", false},
		{"self-hosted", "http://localhost:3000/", false},
		{"unparseable", "://", false},
		{"empty", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			host := &instanceHost{}
			host.Record(appURLConfig(tc.appURL))
			definitions, prod, dev := cdnPair(t, host)
			snap, artBase, _ := definitions.Snapshot(context.Background())
			if snap == nil {
				t.Fatal("no snapshot")
			}
			wantArt, fetched, idle := definitions.prod.artBase, prod, dev
			if tc.dev {
				wantArt, fetched, idle = definitions.dev.artBase, dev, prod
			}
			if artBase != wantArt || fetched.fetches.Load() != 1 || idle.fetches.Load() != 0 {
				t.Fatalf("art %q (want %q), fetched %d, other CDN fetched %d", artBase, wantArt, fetched.fetches.Load(), idle.fetches.Load())
			}
		})
	}
}

func TestCDNDefinitions_ServesProdUntilAV2CallRecordsTheHost(t *testing.T) {
	t.Setenv(config.AppURL, "")
	host := &instanceHost{}
	definitions, prod, dev := cdnPair(t, host)
	if _, artBase, _ := definitions.Snapshot(context.Background()); artBase != definitions.prod.artBase || prod.fetches.Load() != 1 {
		t.Fatalf("before any v2 call: art %q, prod fetches %d", artBase, prod.fetches.Load())
	}
	host.Record(nil)
	host.Record(config.NewGrafanaCfg(nil))
	if host.Load() != "" {
		t.Fatalf("a call without an app URL recorded %q", host.Load())
	}
	host.Record(appURLConfig("https://mystack.grafana-dev.net/"))
	if _, artBase, _ := definitions.Snapshot(context.Background()); artBase != definitions.dev.artBase || dev.fetches.Load() != 1 {
		t.Fatalf("after a dev v2 call: art %q, dev fetches %d", artBase, dev.fetches.Load())
	}
	host.Record(appURLConfig("not a url ://"))
	if host.Load() != "mystack.grafana-dev.net" {
		t.Fatalf("an unreadable app URL replaced the recorded host with %q", host.Load())
	}
}

func TestProcessDefinitions_ArtBaseMatchesTheCatalogHost(t *testing.T) {
	definitions, err := processDefinitions()
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ appURL, art string }{
		{"https://mystack.grafana-dev.net/", devArtBase},
		{"https://mystack.grafana.net/", prodArtBase},
		{"https://mystack.grafana-ops.net/", prodArtBase},
	} {
		host := &instanceHost{}
		host.Record(appURLConfig(tc.appURL))
		source := (&cdnDefinitions{prod: definitions.prod, dev: definitions.dev, host: host}).source()
		if source.artBase != tc.art || source.url != tc.art[:len(tc.art)-len(achievementsArtPath)]+achievements.DefinitionsPath {
			t.Errorf("%s: catalog %q, art %q", tc.appURL, source.url, source.artBase)
		}
	}
	if source := (&cdnDefinitions{prod: definitions.prod, dev: definitions.dev, host: &instanceHost{}}).source(); source.artBase != prodArtBase {
		t.Errorf("unknown host: art %q", source.artBase)
	}
}

func TestPublicFeedInstance_RecordsTheHostFromEveryV2Call(t *testing.T) {
	inner := backend.CallResourceHandlerFunc(func(context.Context, *backend.CallResourceRequest, backend.CallResourceResponseSender) error {
		return nil
	})
	host := &instanceHost{}
	instance := publicFeedInstance{CallResourceHandler: inner, host: host}

	if err := instance.CallResource(context.Background(), &backend.CallResourceRequest{PluginContext: backend.PluginContext{GrafanaConfig: appURLConfig("https://a.grafana-dev.net/")}}, nil); err != nil {
		t.Fatal(err)
	}
	if host.Load() != "a.grafana-dev.net" {
		t.Fatalf("after CallResource: %q", host.Load())
	}
	if _, err := instance.CheckHealth(context.Background(), &backend.CheckHealthRequest{PluginContext: backend.PluginContext{GrafanaConfig: appURLConfig("https://b.grafana.net/")}}); err != nil {
		t.Fatal(err)
	}
	if host.Load() != "b.grafana.net" {
		t.Fatalf("after CheckHealth: %q", host.Load())
	}
}

func TestNewPublicFeedInstance_RecordsTheHostFromItsContext(t *testing.T) {
	previous := processInstanceHost.host.Load()
	t.Cleanup(func() { processInstanceHost.host.Store(previous) })

	ctx := config.WithGrafanaConfig(context.Background(), appURLConfig("https://c.grafana-dev.net/"))
	instance, err := NewPublicFeedInstance(ctx, backend.AppInstanceSettings{})
	if err != nil {
		t.Fatal(err)
	}
	if processInstanceHost.Load() != "c.grafana-dev.net" {
		t.Fatalf("after instance creation: %q", processInstanceHost.Load())
	}
	feed := instance.(publicFeedInstance)
	if feed.host != &processInstanceHost {
		t.Fatal("instance does not record into the process host")
	}
	if err := feed.CallResource(context.Background(), &backend.CallResourceRequest{Method: http.MethodPost, Path: "package-recommendations", URL: "package-recommendations", PluginContext: backend.PluginContext{GrafanaConfig: appURLConfig("https://d.grafana.net/")}}, backend.CallResourceResponseSenderFunc(func(*backend.CallResourceResponse) error { return nil })); err != nil {
		t.Fatal(err)
	}
	if processInstanceHost.Load() != "d.grafana.net" {
		t.Fatalf("after a resource call: %q", processInstanceHost.Load())
	}
}
