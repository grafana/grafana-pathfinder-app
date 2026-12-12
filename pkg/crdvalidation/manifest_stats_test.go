package crdvalidation

import (
	"sort"
	"testing"

	apiextensionsv1 "k8s.io/apiextensions-apiserver/pkg/apis/apiextensions/v1"
)

// These tests pin the optionality contract of `spec.manifest.stats` — the
// guide's computed block statistics, and the denominator for every completion
// percentage recorded against the guide.
//
// Optionality is the whole point of the field's design, and the generated
// schema is what the API server enforces, so it is close to a one-way door: relaxing a required member later would start
// admitting partial stamps that consumers cannot distinguish from real
// measurements, and tightening `stats` itself later would reject every guide
// stored before the field existed. Both invariants are asserted here rather
// than left to a PR description.
//
// What these tests prove, precisely: a stats object that is present but missing
// one of its five members is rejected. That follows from the `required` list
// plus the absence of defaults, and holds however the API treats unknown keys.
//
// What they cannot prove: a misnamed key is never itself refused. `stats`
// spelled some other way is pruned, and because `stats` is optional the guide
// is accepted with no stats at all and no warning. A misnamed member is
// likewise dropped rather than reported, so the only signal an author ever gets
// is a missing required member, never the typo behind it. This contract catches
// a malformed object, not a mistyped key.

// statsSchema returns the generated `spec.manifest` schema and its `stats`
// property from the InteractiveGuide kind.
func statsSchema(t *testing.T) (manifest, stats *apiextensionsv1.JSONSchemaProps) {
	t.Helper()

	spec := crdSpec(t, interactiveGuideKind)
	m, ok := spec.Properties["manifest"]
	if !ok {
		t.Fatal("spec has no manifest")
	}
	s, ok := m.Properties["stats"]
	if !ok {
		t.Fatal("spec.manifest has no stats — the field is not modelled, so a stamp lands in additionalFields or is lost")
	}
	return &m, &s
}

var statsMembers = []string{
	"version",
	"blockCount",
	"sectionCount",
	"completableBlockCount",
	"finalCompletablePosition",
}

// TestManifestStatsIsOptional pins that a guide with no stats at all is still a
// valid guide. Every InteractiveGuide stored before this field existed carries
// no stats, and must keep round-tripping untouched until something stamps it.
func TestManifestStatsIsOptional(t *testing.T) {
	manifest, stats := statsSchema(t)

	for _, name := range manifest.Required {
		if name == "stats" {
			t.Error(`spec.manifest lists "stats" as required: every guide stored before the field existed would fail validation`)
		}
	}
	if stats.Default != nil {
		t.Errorf("spec.manifest.stats carries a default (%s): an unmeasured guide would be served a fabricated measurement", string(stats.Default.Raw))
	}
}

// TestManifestStatsMembersAreAllRequired pins that a stats object, once
// present, must be complete.
//
// This is the invariant with teeth. A member left optional would be absent on a
// partial or malformed stamp, and a consumer reading it back gets a zero that
// is indistinguishable from a guide genuinely measured as having no blocks —
// real-looking data that silently corrupts every percentage derived from it.
// Requiring all five turns a partial stamp into a 422 at write time instead.
func TestManifestStatsMembersAreAllRequired(t *testing.T) {
	_, stats := statsSchema(t)

	required := map[string]bool{}
	for _, name := range stats.Required {
		required[name] = true
	}

	for _, member := range statsMembers {
		prop, ok := stats.Properties[member]
		if !ok {
			t.Errorf("spec.manifest.stats is missing %q", member)
			continue
		}
		if !required[member] {
			t.Errorf("spec.manifest.stats.%s is optional: a partial stamp is accepted and reads back as a real zero", member)
		}
		if prop.Type != "integer" {
			t.Errorf("spec.manifest.stats.%s has type %q, want \"integer\"", member, prop.Type)
		}
	}

	// The object has exactly these five members: an extra one at the top level
	// of spec would be a schema change nobody asked for, and — unlike a block
	// field — a member the app does not emit would make every stamp a 422.
	var got []string
	for name := range stats.Properties {
		got = append(got, name)
	}
	sort.Strings(got)
	want := append([]string(nil), statsMembers...)
	sort.Strings(want)
	if len(got) != len(want) {
		t.Errorf("spec.manifest.stats has members %v, want exactly %v", got, want)
	}
}

// TestManifestStatsMembersHaveNoDefaults is the other half of the same
// invariant. `required` rejects a missing member only while no default fills it
// in: CRD structural-schema defaulting runs before validation, so a defaulted
// member is silently materialised and the required check passes on data the
// producer never sent.
func TestManifestStatsMembersHaveNoDefaults(t *testing.T) {
	_, stats := statsSchema(t)

	for _, member := range statsMembers {
		prop, ok := stats.Properties[member]
		if !ok {
			continue // reported by TestManifestStatsMembersAreAllRequired
		}
		if prop.Default != nil {
			t.Errorf("spec.manifest.stats.%s carries a default (%s): defaulting runs before validation, so a partial stamp is completed for the producer instead of rejected",
				member, string(prop.Default.Raw))
		}
	}
}
