package crdvalidation

import (
	"maps"
	"slices"
	"testing"
)

func TestPathfinderSettingsPreservesOverrideOwnership(t *testing.T) {
	manifest := readManifestFile(t)
	found := false
	for _, version := range manifest.Spec.Versions {
		for _, kind := range version.Kinds {
			if kind.Kind != "PathfinderSettings" {
				continue
			}
			found = true
			spec := kind.Schemas["spec"]
			expectedFields := []string{
				"pathfinderEnabled",
				"recommenderServiceUrl", "tutorialUrl", "acceptedTermsAndConditions", "termsVersion",
				"enableAutoDetection", "requirementsCheckTimeout", "guidedStepTimeout", "disableAutoCollapse",
				"interceptGlobalDocsLinks", "openPanelOnLaunch", "enableLiveSessions", "peerjsHost",
				"peerjsPort", "peerjsKey", "peerjsSecure", "enableCodaTerminal", "enableAiAutoHeal",
				"enableTwoTabController", "devModeEnabled", "enableAssistantDevMode", "enableKioskMode",
				"kioskRulesUrl", "schemaVersion",
			}
			slices.Sort(expectedFields)
			if spec.Properties["pathfinderEnabled"].Type != "boolean" {
				t.Error("pathfinderEnabled must remain a boolean org override")
			}
			if got := slices.Sorted(maps.Keys(spec.Properties)); !slices.Equal(got, expectedFields) {
				t.Fatalf("settings fields differ from the frontend contract: got %v, want %v", got, expectedFields)
			}
			for name, prop := range spec.Properties {
				if prop.Description == "" {
					t.Errorf("%s must retain its API description in the manifest", name)
				}
				if name == "schemaVersion" {
					if prop.Default == nil || string(prop.Default.Raw) != "1" {
						t.Error("schemaVersion must accept sparse creates with a default format version of 1")
					}
					continue
				}
				if slices.Contains(spec.Required, name) || prop.Default != nil {
					t.Errorf("%s must remain optional without a default so an omitted override follows runtime defaults", name)
				}
			}
			for _, name := range []string{"stackId", "accessToken", "secureJsonData", "devModeOptIn", "devModeUserIds"} {
				if _, exists := spec.Properties[name]; exists {
					t.Errorf("%s is not an org-owned setting", name)
				}
			}
			for name, bounds := range map[string][2]float64{
				"requirementsCheckTimeout": {100, 60000},
				"guidedStepTimeout":        {1000, 600000},
				"peerjsPort":               {1, 65535},
			} {
				prop := spec.Properties[name]
				if prop.Type != "integer" || prop.Minimum == nil || prop.Maximum == nil {
					t.Errorf("%s must retain integer bounds %v", name, bounds)
					continue
				}
				minimum, maximum := *prop.Minimum, *prop.Maximum
				if prop.ExclusiveMinimum {
					minimum++
				}
				if prop.ExclusiveMaximum {
					maximum--
				}
				if minimum != bounds[0] || maximum != bounds[1] {
					t.Errorf("%s must retain integer bounds %v", name, bounds)
				}
			}
		}
	}
	if !found {
		t.Fatal("manifest does not serve PathfinderSettings")
	}
	const writer = "pathfinder-backend:settings-editor"
	if !slices.Contains(manifest.Spec.RoleBindings["admin"], writer) {
		t.Error("org admins must retain the settings writer role")
	}
	for role, bindings := range manifest.Spec.RoleBindings {
		if role != "admin" && slices.Contains(bindings, writer) {
			t.Errorf("settings writer role must not bind to %s", role)
		}
	}
}
