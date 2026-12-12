package crdvalidation

import (
	"maps"
	"slices"
	"testing"

	apiextensionsv1 "k8s.io/apiextensions-apiserver/pkg/apis/apiextensions/v1"
)

// These tests pin the CompletionRecord spec contract. completedAt is optional
// because absent means the guide is still in progress, and userEmailHash
// because only an authenticated Cloud user has an email to hash. Every other
// field must stay required, because the schema is what the API server enforces
// on writers that bypass the plugin backend.

const completionRecordKind = "CompletionRecord"

func completionRecordManifestSpec(t *testing.T) apiextensionsv1.JSONSchemaProps {
	t.Helper()

	spec, ok := manifestFileKindNamed(t, completionRecordKind).Schemas["spec"]
	if !ok {
		t.Fatal("CompletionRecord has no spec schema in the manifest")
	}
	return spec
}

func completionRecordCRDSpec(t *testing.T) apiextensionsv1.JSONSchemaProps {
	t.Helper()
	return crdSpec(t, completionRecordKind)
}

func TestCompletionRecordSpecContract(t *testing.T) {
	required := []string{
		"guideId", "guideSource", "guideTitle", "pathId", "source",
		"durationSeconds", "completionPercent", "guideCategory", "platform",
		"userId", "userLogin", "userDisplayName", "recordedAt", "orgId",
		"stackNamespace", "schemaVersion",
	}
	optional := []string{"completedAt", "userEmailHash"}

	check := func(t *testing.T, spec apiextensionsv1.JSONSchemaProps) {
		if slices.Contains(spec.Required, "completedAt") {
			t.Error("completedAt must stay optional: absent means the guide is in progress")
		}

		gotRequired := map[string]bool{}
		for _, name := range spec.Required {
			gotRequired[name] = true
		}
		wantRequired := map[string]bool{}
		for _, name := range required {
			wantRequired[name] = true
			if !gotRequired[name] {
				t.Errorf("spec.%s must be required", name)
			}
		}
		for name := range gotRequired {
			if !wantRequired[name] {
				t.Errorf("spec.%s is required but not in the contract", name)
			}
		}

		want := append(append([]string{}, required...), optional...)
		slices.Sort(want)
		if got := slices.Sorted(maps.Keys(spec.Properties)); !slices.Equal(got, want) {
			t.Errorf("CompletionRecord spec fields differ from the contract: got %v, want %v", got, want)
		}

		if prop, ok := spec.Properties["completedAt"]; ok && prop.Default != nil {
			t.Error("spec.completedAt must not carry a default: defaulting would invent a completion time for an in-progress record")
		}
		if prop, ok := spec.Properties["userEmailHash"]; ok && prop.Default != nil {
			t.Error("spec.userEmailHash must not carry a default: defaulting would attribute a record to an email nobody supplied")
		}

		for name, prop := range spec.Properties {
			if prop.Description == "" {
				t.Errorf("%s must retain its API description", name)
			}
		}
	}

	t.Run("manifest", func(t *testing.T) { check(t, completionRecordManifestSpec(t)) })
	t.Run("crd", func(t *testing.T) { check(t, completionRecordCRDSpec(t)) })
}
