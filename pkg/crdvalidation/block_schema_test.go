package crdvalidation

import (
	"testing"

	apiextensionsv1 "k8s.io/apiextensions-apiserver/pkg/apis/apiextensions/v1"
)

// These tests guard a failure mode distinct from the one in schema_test.go.
// That file asks "is the generated schema a valid Kubernetes schema" — a
// question about the manifest. These ask "does the schema accept the fields authors
// actually write" — a question about content.
//
// The distinction matters because `spec.blocks[]` is a structural schema, so a
// block field the schema does not declare is *pruned*, not rejected: the write
// returns 200 and the field is gone on the next GET. There is no 422 and no
// warning, which is the opposite of the strict behaviour at the top level of
// `spec` and makes the loss easy to miss. Every field asserted below was
// verified missing from this schema while present in real authored guides.

const interactiveGuideKind = "InteractiveGuide"

func blockSchema(t *testing.T) *apiextensionsv1.JSONSchemaProps {
	t.Helper()

	spec := crdSpec(t, interactiveGuideKind)
	blocks, ok := spec.Properties["blocks"]
	if !ok || blocks.Items == nil || blocks.Items.Schema == nil {
		t.Fatal("spec has no blocks[] item schema")
	}
	return blocks.Items.Schema
}

// TestBlockAndNestedBlockAgree pins the invariant that #Block and #NestedBlock
// carry identical fields.
//
// They are separate structs in the generated CRD (#NestedBlock exists to break
// the recursion that would otherwise blow up the OpenAPI schema), and they were
// previously two hand-maintained field lists that had drifted. When they
// disagree, whether a field survives a write depends on nothing but how deeply
// the block happened to be nested — the same guide loses different fields at
// different depths.
//
// The CUE composes both from one shared `_blockFields` list, so this holds by
// construction; the test is here to fail loudly if they are ever re-split.
func TestBlockAndNestedBlockAgree(t *testing.T) {
	block := blockSchema(t)

	nested, ok := block.Properties["blocks"]
	if !ok || nested.Items == nil || nested.Items.Schema == nil {
		t.Fatal("#Block has no blocks[] item schema")
	}
	nestedProps := nested.Items.Schema.Properties

	// The three container fields are legitimately asymmetric: #Block types its
	// children as #NestedBlock, while #NestedBlock leaves its own children
	// untyped so the generator emits x-kubernetes-preserve-unknown-fields and
	// nesting deeper than two levels passes through instead of being pruned.
	containers := map[string]bool{"blocks": true, "whenTrue": true, "whenFalse": true}

	for name := range block.Properties {
		if containers[name] {
			continue
		}
		if _, found := nestedProps[name]; !found {
			t.Errorf("#Block declares %q but #NestedBlock does not: the field is pruned whenever the block is nested", name)
		}
	}
	for name := range nestedProps {
		if containers[name] {
			continue
		}
		if _, found := block.Properties[name]; !found {
			t.Errorf("#NestedBlock declares %q but #Block does not: the field is pruned at the top level", name)
		}
	}
}

// TestBlockSchemaCoversAppFields locks in the fields that were being silently
// dropped, so the schema cannot regress to pruning them.
//
// The block schema in src/types/json-guide.schema.ts (KNOWN_FIELDS) defines
// what authors can write; this schema defines what survives a write. When a
// block gains a field, add it to `_blockFields` in kinds/interactiveguide.cue
// and extend this list.
func TestBlockSchemaCoversAppFields(t *testing.T) {
	block := blockSchema(t)

	// Counts are uses across the 540 guides in grafana/interactive-tutorials at
	// the time this was written — these were being lost from live content.
	observedInCorpus := []string{
		"autoCollapse", // section, 187 uses across 163 files
		"start",        // video, 39
		"end",          // video, 28
		"code",         // code-block, 5 — without it the block inserts nothing
		"language",     // code-block, 5
		"command",      // terminal, 3 — without it the block runs nothing
		"welcome",      // grot-guide
		"screens",      // grot-guide
		"vmTemplate",   // terminal-connect
		"vmApp",        // terminal-connect
	}
	// Accepted by the app's schema, not yet used by any corpus guide.
	schemaOnly := []string{
		// targetstate is string-only: the frontend coerces a bare boolean before
		// serializing (#1493), because a bool-or-string field cannot be modelled
		// here at all.
		"targetstate",
		"authorNote", "collapsed", "shuffle", "openGuide", "datasourceFilter",
		"snippetId", "buttonText", "vmScenario", "credentials",
		"mode", "brief", "setupCommands", "setupScript", "successCriteria",
		"hintLevels", "failureMessage",
	}

	for _, f := range append(observedInCorpus, schemaOnly...) {
		if _, ok := block.Properties[f]; !ok {
			t.Errorf("#Block is missing %q: writes carrying it return 200 and silently lose the field", f)
		}
	}

	steps, ok := block.Properties["steps"]
	if !ok || steps.Items == nil || steps.Items.Schema == nil {
		t.Fatal("#Block has no steps[] item schema")
	}
	for _, f := range []string{"id", "targetstate"} {
		if _, ok := steps.Items.Schema.Properties[f]; !ok {
			t.Errorf("#Step is missing %q", f)
		}
	}

	choices, ok := block.Properties["choices"]
	if !ok || choices.Items == nil || choices.Items.Schema == nil {
		t.Fatal("#Block has no choices[] item schema")
	}
	if _, ok := choices.Items.Schema.Properties["pinned"]; !ok {
		t.Error(`#QuizChoice is missing "pinned"`)
	}
}

// TestEverySchemaNodeDeclaresAType complements
// TestGeneratedCRDsAreValidKubernetesSchemas: unmarshaling proves the manifest
// deserializes, but a node that deserializes fine can still leave `type` empty,
// which makes the CRD non-structural and rejected on apply. Kubernetes requires
// every node to declare a type unless it opts out via
// x-kubernetes-preserve-unknown-fields or x-kubernetes-int-or-string.
func TestEverySchemaNodeDeclaresAType(t *testing.T) {
	for _, kind := range embeddedKinds(t) {
		walkSchemaNodes(t, kind.Kind+":"+servedVersion, crdSchema(t, kind))
	}
}

func walkSchemaNodes(t *testing.T, path string, s *apiextensionsv1.JSONSchemaProps) {
	t.Helper()
	preserves := s.XPreserveUnknownFields != nil && *s.XPreserveUnknownFields
	if s.Type == "" && !preserves && !s.XIntOrString {
		t.Errorf("%s: schema node declares no type, which makes the CRD non-structural", path)
	}
	for name, prop := range s.Properties {
		walkSchemaNodes(t, path+"."+name, &prop)
	}
	if s.Items != nil && s.Items.Schema != nil {
		walkSchemaNodes(t, path+"[]", s.Items.Schema)
	}
	if s.AdditionalProperties != nil && s.AdditionalProperties.Schema != nil {
		walkSchemaNodes(t, path+"{}", s.AdditionalProperties.Schema)
	}
}

func TestCredentialsAreValidatedToolRequests(t *testing.T) {
	block := blockSchema(t)
	for name, schema := range map[string]*apiextensionsv1.JSONSchemaProps{
		"block":        block,
		"nested block": block.Properties["blocks"].Items.Schema,
	} {
		t.Run(name, func(t *testing.T) {
			field := schema.Properties["credentials"]
			if field.Type != "array" || field.Items == nil || field.Items.Schema == nil {
				t.Fatal("credentials must be an array of tool requests")
			}
			request := field.Items.Schema
			tool := request.Properties["tool"]
			if request.Type != "object" || tool.Type != "string" || tool.Pattern != "^gcx$" {
				t.Fatal("credential tool must be constrained to gcx")
			}
			if len(request.Required) != 1 || request.Required[0] != "tool" {
				t.Fatal("credential requests must name their tool")
			}
			for _, required := range schema.Required {
				if required == "credentials" {
					t.Fatal("credentials must remain optional for existing guides")
				}
			}
		})
	}
}
