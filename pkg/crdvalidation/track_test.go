package crdvalidation

import (
	"testing"

	apiextensionsv1 "k8s.io/apiextensions-apiserver/pkg/apis/apiextensions/v1"
)

// trackItemSchema returns the generated spec.manifest.tracks[] item schema —
// the #Track shape — from the InteractiveGuide kind.
func trackItemSchema(t *testing.T) *apiextensionsv1.JSONSchemaProps {
	t.Helper()

	spec := crdSpec(t, interactiveGuideKind)
	manifest, ok := spec.Properties["manifest"]
	if !ok {
		t.Fatal("spec has no manifest")
	}
	tracks, ok := manifest.Properties["tracks"]
	if !ok || tracks.Items == nil || tracks.Items.Schema == nil {
		t.Fatal("spec.manifest has no tracks[] item schema")
	}
	return tracks.Items.Schema
}

// TestTrackDescriptionIsOptional pins the optionality contract of #Track's
// description field. A track written before this field existed — including
// every track shipped under grafana-pathfinder-backend#93 — must keep round-tripping with no
// description at all, and a track that does carry one must not be forced
// into any particular shape by a default.
func TestTrackDescriptionIsOptional(t *testing.T) {
	track := trackItemSchema(t)

	description, ok := track.Properties["description"]
	if !ok {
		t.Fatal(`#Track is missing "description": writes carrying it return 200 and silently lose the field`)
	}
	if description.Default != nil {
		t.Errorf(`#Track.description carries a default (%s): a track authored with no description would be served a fabricated one`, string(description.Default.Raw))
	}
	if description.Type != "string" {
		t.Errorf("#Track.description has type %q, want %q", description.Type, "string")
	}

	for _, name := range track.Required {
		if name == "description" {
			t.Error(`#Track lists "description" as required: every track stored before this field existed would fail validation`)
		}
	}
}

// TestTrackRequiredFieldsUnchanged pins that adding description did not
// disturb #Track's existing required members (trackId, label, guides) — the
// backward-compatibility guarantee this change is required to hold.
func TestTrackRequiredFieldsUnchanged(t *testing.T) {
	track := trackItemSchema(t)

	required := map[string]bool{}
	for _, name := range track.Required {
		required[name] = true
	}

	for _, member := range []string{"trackId", "label", "guides"} {
		if _, ok := track.Properties[member]; !ok {
			t.Errorf("#Track is missing %q", member)
			continue
		}
		if !required[member] {
			t.Errorf("#Track.%s is no longer required", member)
		}
	}
}
