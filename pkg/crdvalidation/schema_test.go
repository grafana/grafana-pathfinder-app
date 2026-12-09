// Package crdvalidation guards the pathfinderbackend.ext.grafana.app schemas
// this repository owns: the manifest in src/app-sdk-manifest.json and the copy
// embedded in pkg/generated/manifestdata, both generated from kinds/.
//
// The kinds-drift CI job proves the generated output is reproducible from the
// kinds/ CUE source. It does not prove the output is a valid Kubernetes CRD
// schema: a CUE disjunction like `string | [...string]` round-trips perfectly
// while rendering an invalid JSONSchemaProps (a `type` array, or a `oneOf` of
// two empty schemas that rejects every value), which otherwise surfaces only
// when the API server is asked to serve the kind.
package crdvalidation

import (
	"testing"
)

// TestGeneratedCRDsAreValidKubernetesSchemas unmarshals every kind's schema
// into the apiextensions/v1 Go types the Kubernetes apiserver uses, from both
// generated copies, so a schema that does not survive that round-trip fails CI.
func TestGeneratedCRDsAreValidKubernetesSchemas(t *testing.T) {
	kinds := embeddedKinds(t)
	if len(kinds) == 0 {
		t.Fatal("embedded manifest serves no kinds: check the generation step")
	}
	for _, kind := range kinds {
		t.Run(kind.Kind, func(t *testing.T) {
			if kind.Kind == "" {
				t.Fatal("embedded manifest kind has no name")
			}
			schema := crdSchema(t, kind)
			if _, ok := schema.Properties["spec"]; !ok {
				t.Fatalf("%s: version %q has no spec schema", kind.Kind, servedVersion)
			}
		})
	}

	fileKinds := manifestFileKinds(t)
	if len(fileKinds) != len(kinds) {
		t.Errorf("%s serves %d kinds, the embedded manifest %d", manifestFilePath, len(fileKinds), len(kinds))
	}
	for _, kind := range fileKinds {
		if kind.Kind == "" {
			t.Errorf("%s lists a kind with no name", manifestFilePath)
		}
		if _, ok := kind.Schemas["spec"]; !ok {
			t.Errorf("%s: %s has no spec schema", manifestFilePath, kind.Kind)
		}
	}
}
