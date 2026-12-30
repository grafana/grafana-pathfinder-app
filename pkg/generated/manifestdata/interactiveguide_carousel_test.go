package manifestdata_test

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/grafana/grafana-app-sdk/app"
	appmanifest "github.com/grafana/grafana-app-sdk/app/appmanifest/v1alpha2"
	guides "github.com/grafana/grafana-pathfinder-app/pkg/generated/interactiveguide/v1alpha1"
	"github.com/grafana/grafana-pathfinder-app/pkg/generated/manifestdata"
	"github.com/stretchr/testify/require"
	"k8s.io/apiextensions-apiserver/pkg/apis/apiextensions"
	apiextv1 "k8s.io/apiextensions-apiserver/pkg/apis/apiextensions/v1"
	structuralschema "k8s.io/apiextensions-apiserver/pkg/apiserver/schema"
	"k8s.io/apiextensions-apiserver/pkg/apiserver/schema/pruning"
)

func TestInteractiveGuideCarouselSurvivesPruningAndRoundTrip(t *testing.T) {
	t.Run("embedded manifest", func(t *testing.T) {
		manifest := manifestdata.LocalManifest()
		assertCarouselPruneAndRoundTrip(t, *manifest.ManifestData)
	})
	t.Run("plugin manifest", func(t *testing.T) {
		data, err := os.ReadFile("../../../src/app-sdk-manifest.json")
		require.NoError(t, err)
		var manifest appmanifest.AppManifest
		require.NoError(t, json.Unmarshal(data, &manifest))
		converted, err := manifest.Spec.ToManifestData()
		require.NoError(t, err)
		assertCarouselPruneAndRoundTrip(t, converted)
	})
}

func assertCarouselPruneAndRoundTrip(t *testing.T, manifest app.ManifestData) {
	t.Helper()
	for _, version := range manifest.Versions {
		for _, kind := range version.Kinds {
			if version.Name != "v1alpha1" || kind.Kind != "InteractiveGuide" {
				continue
			}
			require.NotNil(t, kind.Schema)
			openAPI, err := kind.Schema.AsCRDOpenAPI3(kind.Kind)
			require.NoError(t, err)
			wireSchema, err := json.Marshal(openAPI)
			require.NoError(t, err)
			var v1Schema apiextv1.JSONSchemaProps
			require.NoError(t, json.Unmarshal(wireSchema, &v1Schema))
			var schema apiextensions.JSONSchemaProps
			require.NoError(t, apiextv1.Convert_v1_JSONSchemaProps_To_apiextensions_JSONSchemaProps(&v1Schema, &schema, nil))
			structural, err := structuralschema.NewStructural(&schema)
			require.NoError(t, err)
			assertCarouselPruning(t, structural)
			return
		}
	}
	t.Fatal("generated manifest is missing InteractiveGuide/v1alpha1")
}

func assertCarouselPruning(t *testing.T, schema *structuralschema.Structural) {
	t.Helper()
	const orderedItems = `[{"src":"assets/before.png","alt":"Before the change","caption":"Before"},{"src":"https://example.com/after.png","alt":"After the change"}]`
	const carousel = `{"type":"carousel","id":"compare","items":` + orderedItems + `}`
	const spec = `{"id":"examples","title":"Examples","blocks":[` + carousel + `,{"type":"section","blocks":[` + carousel + `]}]}`

	var input map[string]any
	require.NoError(t, json.Unmarshal([]byte(`{"spec":`+spec+`}`), &input))
	blocks := input["spec"].(map[string]any)["blocks"].([]any)
	top := blocks[0].(map[string]any)
	nested := blocks[1].(map[string]any)["blocks"].([]any)[0].(map[string]any)
	for _, block := range []map[string]any{top, nested} {
		block["items"].([]any)[0].(map[string]any)["undeclared"] = "prune this field"
	}
	pruning.Prune(input, schema, true)
	prunedSpec, err := json.Marshal(input["spec"])
	require.NoError(t, err)
	require.JSONEq(t, spec, string(prunedSpec))

	var guide guides.Spec
	require.NoError(t, json.Unmarshal(prunedSpec, &guide))
	reencoded, err := json.Marshal(guide)
	require.NoError(t, err)
	require.JSONEq(t, spec, string(reencoded))
}
