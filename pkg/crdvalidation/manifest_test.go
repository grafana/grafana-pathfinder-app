package crdvalidation

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/grafana/grafana-app-sdk/app"
	apiextensionsv1 "k8s.io/apiextensions-apiserver/pkg/apis/apiextensions/v1"

	"github.com/grafana/grafana-pathfinder-app/pkg/generated/manifestdata"
)

const (
	manifestFilePath = "../../src/app-sdk-manifest.json"
	servedVersion    = "v1alpha1"
)

type manifestFileKind struct {
	Kind    string                                     `json:"kind"`
	Plural  string                                     `json:"plural"`
	Schemas map[string]apiextensionsv1.JSONSchemaProps `json:"schemas"`
}

type manifestRoleKind struct {
	Kind          string   `json:"kind"`
	PermissionSet string   `json:"permissionSet"`
	Verbs         []string `json:"verbs"`
}

type manifestRole struct {
	Kinds []manifestRoleKind `json:"kinds"`
}

type manifestFile struct {
	Spec struct {
		Versions []struct {
			Name  string             `json:"name"`
			Kinds []manifestFileKind `json:"kinds"`
		} `json:"versions"`
		Roles        map[string]manifestRole `json:"roles"`
		RoleBindings map[string][]string     `json:"roleBindings"`
	} `json:"spec"`
}

func readManifestFile(t *testing.T) manifestFile {
	t.Helper()

	raw, err := os.ReadFile(manifestFilePath)
	if err != nil {
		t.Fatalf("reading %s: %v", manifestFilePath, err)
	}
	var manifest manifestFile
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatalf("%s does not unmarshal into apiextensions/v1 schemas: %v", manifestFilePath, err)
	}
	return manifest
}

func manifestFileKinds(t *testing.T) []manifestFileKind {
	t.Helper()

	for _, version := range readManifestFile(t).Spec.Versions {
		if version.Name == servedVersion {
			return version.Kinds
		}
	}
	t.Fatalf("%s does not serve %s", manifestFilePath, servedVersion)
	return nil
}

func manifestFileKindNamed(t *testing.T, name string) manifestFileKind {
	t.Helper()

	for _, kind := range manifestFileKinds(t) {
		if kind.Kind == name {
			return kind
		}
	}
	t.Fatalf("%s does not serve %s %s", manifestFilePath, name, servedVersion)
	return manifestFileKind{}
}

func embeddedKinds(t *testing.T) []app.ManifestVersionKind {
	t.Helper()

	data := manifestdata.LocalManifest().ManifestData
	if data == nil {
		t.Fatal("embedded manifest carries no data")
	}
	for _, version := range data.Versions {
		if version.Name == servedVersion {
			return version.Kinds
		}
	}
	t.Fatalf("embedded manifest does not serve %s", servedVersion)
	return nil
}

func embeddedKindNamed(t *testing.T, name string) app.ManifestVersionKind {
	t.Helper()

	for _, kind := range embeddedKinds(t) {
		if kind.Kind == name {
			return kind
		}
	}
	t.Fatalf("embedded manifest does not serve %s %s", name, servedVersion)
	return app.ManifestVersionKind{}
}

// crdSchema renders a kind the way the SDK hands it to the API server: refs
// inlined, recursion and open maps as x-kubernetes-preserve-unknown-fields.
func crdSchema(t *testing.T, kind app.ManifestVersionKind) *apiextensionsv1.JSONSchemaProps {
	t.Helper()

	if kind.Schema == nil {
		t.Fatalf("%s has no schema", kind.Kind)
	}
	properties, err := kind.Schema.AsCRDMap(kind.Kind)
	if err != nil {
		t.Fatalf("%s does not resolve into a CRD schema: %v", kind.Kind, err)
	}
	raw, err := json.Marshal(map[string]any{"type": "object", "properties": properties})
	if err != nil {
		t.Fatalf("marshaling %s CRD schema: %v", kind.Kind, err)
	}
	var schema apiextensionsv1.JSONSchemaProps
	if err := json.Unmarshal(raw, &schema); err != nil {
		t.Fatalf("%s does not unmarshal into a valid apiextensions/v1 schema "+
			"(this is what the apiserver would reject on apply): %v", kind.Kind, err)
	}
	return &schema
}

func crdSpec(t *testing.T, kindName string) apiextensionsv1.JSONSchemaProps {
	t.Helper()

	spec, ok := crdSchema(t, embeddedKindNamed(t, kindName)).Properties["spec"]
	if !ok {
		t.Fatalf("%s %s schema has no spec", kindName, servedVersion)
	}
	return spec
}
