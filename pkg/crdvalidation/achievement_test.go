package crdvalidation

import (
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	apiextensionsv1 "k8s.io/apiextensions-apiserver/pkg/apis/apiextensions/v1"
)

// These tests pin the AchievementAward and AchievementProgress contracts
// (pathfinder-rfcs rfc/ACHIEVEMENTS.md §6.4). The generated schema is what the
// API server enforces, so every field and bound here is a one-way door once
// merged.

type achievementKindContract struct {
	kind     string
	plural   string
	required []string
	optional []string
	// strings are [minLength, maxLength] per field; -1 means unbounded.
	strings map[string][2]int64
	// integers are [minimum, maximum] per field, inclusive; nil means unbounded.
	integers map[string][2]*int64
	// timestamps must be RFC 3339 date-times in UTC.
	timestamps []string
	// defaults are the only fields allowed a default, mapped to its raw JSON.
	defaults map[string]string
}

func ptr(v int64) *int64 { return &v }

var achievementAwardContract = achievementKindContract{
	kind:   "AchievementAward",
	plural: "AchievementAwards",
	required: []string{
		"achievementId", "tierId", "entity",
		"earnedAt", "userId", "orgId", "stackNamespace", "schemaVersion",
	},
	optional: []string{"userLogin", "userDisplayName"},
	strings: map[string][2]int64{
		"achievementId":  {1, 128},
		"tierId":         {0, 64},
		"entity":         {1, 32},
		"userId":         {1, -1},
		"stackNamespace": {1, -1},
	},
	integers: map[string][2]*int64{
		"schemaVersion": {ptr(1), nil},
		"orgId":         {nil, nil},
	},
	timestamps: []string{"earnedAt"},
}

var achievementProgressContract = achievementKindContract{
	kind:   "AchievementProgress",
	plural: "AchievementProgresses",
	required: []string{
		"achievementId", "tierIds", "units", "points",
		"updatedAt", "userId", "orgId", "stackNamespace", "schemaVersion",
	},
	// Rows stored before eventIds existed have none.
	optional: []string{"eventIds"},
	strings: map[string][2]int64{
		"achievementId":  {1, 128},
		"userId":         {1, -1},
		"stackNamespace": {1, -1},
	},
	integers: map[string][2]*int64{
		"schemaVersion": {ptr(1), nil},
		"orgId":         {nil, nil},
		"points":        {ptr(0), ptr(199)},
	},
	timestamps: []string{"updatedAt"},
	// Rows stored before points existed must read back as 0 points.
	defaults: map[string]string{"points": "0"},
}

func achievementManifestSpec(t *testing.T, kindName, plural string) apiextensionsv1.JSONSchemaProps {
	t.Helper()

	kind := manifestFileKindNamed(t, kindName)
	if kind.Plural != plural {
		t.Fatalf("%s plural is %q, want %q", kindName, kind.Plural, plural)
	}
	spec, ok := kind.Schemas["spec"]
	if !ok {
		t.Fatalf("%s has no spec schema in the manifest", kindName)
	}
	return spec
}

func achievementCRDSpec(t *testing.T, kindName string) apiextensionsv1.JSONSchemaProps {
	t.Helper()

	if scope := embeddedKindNamed(t, kindName).Scope; scope != string(apiextensionsv1.NamespaceScoped) {
		t.Errorf("%s scope = %q, want Namespaced", kindName, scope)
	}
	return crdSpec(t, kindName)
}

// inclusiveBounds returns a numeric property's bounds with exclusive limits
// folded into inclusive ones, so a bound reads the same however CUE spelled it.
func inclusiveBounds(prop apiextensionsv1.JSONSchemaProps) (minimum, maximum *int64) {
	if prop.Minimum != nil {
		v := int64(*prop.Minimum)
		if prop.ExclusiveMinimum {
			v++
		}
		minimum = &v
	}
	if prop.Maximum != nil {
		v := int64(*prop.Maximum)
		if prop.ExclusiveMaximum {
			v--
		}
		maximum = &v
	}
	return minimum, maximum
}

func TestAchievementSpecContracts(t *testing.T) {
	for _, c := range []achievementKindContract{achievementAwardContract, achievementProgressContract} {
		t.Run(c.kind, func(t *testing.T) {
			check := func(t *testing.T, spec apiextensionsv1.JSONSchemaProps) {
				gotRequired := map[string]bool{}
				for _, name := range spec.Required {
					gotRequired[name] = true
				}
				for _, name := range c.required {
					if !gotRequired[name] {
						t.Errorf("spec.%s must be required", name)
					}
					delete(gotRequired, name)
				}
				for name := range gotRequired {
					t.Errorf("spec.%s is required but not in the contract", name)
				}
				for _, name := range c.optional {
					if slices.Contains(spec.Required, name) {
						t.Errorf("spec.%s must stay optional", name)
					}
				}

				want := append(append([]string{}, c.required...), c.optional...)
				slices.Sort(want)
				if got := slices.Sorted(maps.Keys(spec.Properties)); !slices.Equal(got, want) {
					t.Errorf("%s spec fields differ from the contract: got %v, want %v", c.kind, got, want)
				}

				for name, prop := range spec.Properties {
					if prop.Description == "" {
						t.Errorf("%s must retain its API description", name)
					}
					// Defaulting runs before validation, so a defaulted member would
					// be materialised for a writer that omitted it instead of rejected.
					want, allowed := c.defaults[name]
					switch {
					case allowed && (prop.Default == nil || string(prop.Default.Raw) != want):
						t.Errorf("spec.%s default = %v, want %s", name, prop.Default, want)
					case !allowed && prop.Default != nil:
						t.Errorf("spec.%s carries a default (%s): an omitted field would be filled in, not rejected", name, string(prop.Default.Raw))
					}
				}

				for name, bounds := range c.strings {
					prop := spec.Properties[name]
					if prop.Type != "string" {
						t.Errorf("spec.%s has type %q, want string", name, prop.Type)
						continue
					}
					var gotMin, gotMax int64 = 0, -1
					if prop.MinLength != nil {
						gotMin = *prop.MinLength
					}
					if prop.MaxLength != nil {
						gotMax = *prop.MaxLength
					}
					if gotMin != bounds[0] || gotMax != bounds[1] {
						t.Errorf("spec.%s length bounds = [%d, %d], want [%d, %d] (-1 is unbounded)", name, gotMin, gotMax, bounds[0], bounds[1])
					}
				}

				for name, bounds := range c.integers {
					prop := spec.Properties[name]
					if prop.Type != "integer" {
						t.Errorf("spec.%s has type %q, want integer", name, prop.Type)
						continue
					}
					gotMin, gotMax := inclusiveBounds(prop)
					for _, side := range []struct {
						label     string
						got, want *int64
					}{{"minimum", gotMin, bounds[0]}, {"maximum", gotMax, bounds[1]}} {
						switch {
						case side.want == nil && side.got != nil:
							t.Errorf("spec.%s has unexpected %s %d", name, side.label, *side.got)
						case side.want != nil && side.got == nil:
							t.Errorf("spec.%s lost its %s %d", name, side.label, *side.want)
						case side.want != nil && *side.got != *side.want:
							t.Errorf("spec.%s %s = %d, want %d", name, side.label, *side.got, *side.want)
						}
					}
				}
			}

			t.Run("manifest", func(t *testing.T) { check(t, achievementManifestSpec(t, c.kind, c.plural)) })
			t.Run("crd", func(t *testing.T) { check(t, achievementCRDSpec(t, c.kind)) })
		})
	}
}

// admitsTimestamp applies a string property's format and pattern the way the
// apiserver does: date-time must parse as RFC 3339, and pattern is a Go regexp.
func admitsTimestamp(t *testing.T, prop apiextensionsv1.JSONSchemaProps, value string) bool {
	t.Helper()
	if prop.Format != "date-time" {
		t.Fatalf("format = %q, want date-time", prop.Format)
	}
	if _, err := time.Parse(time.RFC3339Nano, value); err != nil {
		return false
	}
	return prop.Pattern == "" || regexp.MustCompile(prop.Pattern).MatchString(value)
}

func TestAchievementTimestampsAreUTCDateTimes(t *testing.T) {
	accepted := []string{"2026-11-04T09:30:00Z", "2026-11-04T09:30:00.123Z"}
	rejected := []string{"", "yesterday", "2026-11-04", "2026-11-04 09:30:00Z", "2026-11-04T09:30:00+02:00", "2026-11-04T09:30:00"}

	for _, c := range []achievementKindContract{achievementAwardContract, achievementProgressContract} {
		t.Run(c.kind, func(t *testing.T) {
			check := func(t *testing.T, spec apiextensionsv1.JSONSchemaProps) {
				for _, name := range c.timestamps {
					prop := spec.Properties[name]
					if prop.Type != "string" {
						t.Errorf("spec.%s has type %q, want string", name, prop.Type)
						continue
					}
					for _, v := range accepted {
						if !admitsTimestamp(t, prop, v) {
							t.Errorf("spec.%s rejects UTC timestamp %q", name, v)
						}
					}
					for _, v := range rejected {
						if admitsTimestamp(t, prop, v) {
							t.Errorf("spec.%s admits %q, which is not an RFC 3339 UTC timestamp", name, v)
						}
					}
				}
			}

			t.Run("manifest", func(t *testing.T) { check(t, achievementManifestSpec(t, c.kind, c.plural)) })
			t.Run("crd", func(t *testing.T) { check(t, achievementCRDSpec(t, c.kind)) })
		})
	}
}

// maxUnitKeyBytes is the unit-key limit set by RFC §6.4 and enforced by the
// evaluator in pkg/achievements. The CRD uses it as a character limit,
// which admits every unit within the byte limit.
const maxUnitKeyBytes = 520

// admitsString applies a string schema's pattern and length bounds the way the
// apiserver does: lengths count characters, and pattern is a Go regexp.
func admitsString(prop apiextensionsv1.JSONSchemaProps, value string) bool {
	n := int64(utf8.RuneCountInString(value))
	if prop.MaxLength != nil && n > *prop.MaxLength {
		return false
	}
	if prop.MinLength != nil && n < *prop.MinLength {
		return false
	}
	return prop.Pattern == "" || regexp.MustCompile(prop.Pattern).MatchString(value)
}

var (
	validTierIDs   = []string{"bronze", "silver", "gold", "tier-2", strings.Repeat("a", 64)}
	invalidTierIDs = []string{"", "Gold", "2nd", "-gold", "gold!", "gold tier", "silver_2", strings.Repeat("a", 65)}
)

func TestAchievementTierIDsAreCatalogSlugs(t *testing.T) {
	checkSlug := func(t *testing.T, field string, prop apiextensionsv1.JSONSchemaProps) {
		t.Helper()
		if prop.Type != "string" {
			t.Fatalf("%s has type %q, want string", field, prop.Type)
		}
		for _, v := range validTierIDs {
			if !admitsString(prop, v) {
				t.Errorf("%s rejects catalog slug %q", field, v)
			}
		}
		for _, v := range invalidTierIDs {
			if admitsString(prop, v) {
				t.Errorf("%s admits %q, which is not a catalog slug", field, v)
			}
		}
	}

	award := func(t *testing.T, spec apiextensionsv1.JSONSchemaProps) {
		checkSlug(t, "spec.tierId", spec.Properties["tierId"])
	}
	progress := func(t *testing.T, spec apiextensionsv1.JSONSchemaProps) {
		ids := spec.Properties["tierIds"]
		if ids.Type != "array" {
			t.Fatalf("spec.tierIds has type %q, want array", ids.Type)
		}
		if ids.MaxItems == nil || *ids.MaxItems != 10 {
			t.Errorf("spec.tierIds maxItems = %v, want 10", ids.MaxItems)
		}
		if ids.MinItems != nil && *ids.MinItems != 0 {
			t.Errorf("spec.tierIds minItems = %d, want none: a fresh record holds no tiers", *ids.MinItems)
		}
		// Kubernetes refuses a CRD whose schema sets uniqueItems, so duplicates
		// stay the writer's job until codegen can emit a set list type.
		if ids.UniqueItems {
			t.Error("spec.tierIds sets uniqueItems, which makes the CRD unservable")
		}
		if ids.Items == nil || ids.Items.Schema == nil {
			t.Fatal("spec.tierIds has no item schema")
		}
		checkSlug(t, "spec.tierIds[]", *ids.Items.Schema)
	}

	t.Run("AchievementAward", func(t *testing.T) {
		c := achievementAwardContract
		t.Run("manifest", func(t *testing.T) { award(t, achievementManifestSpec(t, c.kind, c.plural)) })
		t.Run("crd", func(t *testing.T) { award(t, achievementCRDSpec(t, c.kind)) })
	})
	t.Run("AchievementProgress", func(t *testing.T) {
		c := achievementProgressContract
		t.Run("manifest", func(t *testing.T) { progress(t, achievementManifestSpec(t, c.kind, c.plural)) })
		t.Run("crd", func(t *testing.T) { progress(t, achievementCRDSpec(t, c.kind)) })
	})
}

func TestAchievementProgressUnitsAreBounded(t *testing.T) {
	check := func(t *testing.T, spec apiextensionsv1.JSONSchemaProps) {
		units := spec.Properties["units"]
		if units.Type != "array" {
			t.Fatalf("spec.units has type %q, want array", units.Type)
		}
		if units.MaxItems == nil || *units.MaxItems != 200 {
			t.Errorf("spec.units maxItems = %v, want 200", units.MaxItems)
		}
		if units.MinItems != nil && *units.MinItems != 0 {
			t.Errorf("spec.units minItems = %d, want none: a fresh record starts with no units", *units.MinItems)
		}
		if units.Items == nil || units.Items.Schema == nil {
			t.Fatal("spec.units has no item schema")
		}
		item := units.Items.Schema
		if item.Type != "string" {
			t.Errorf("spec.units items have type %q, want string", item.Type)
		}
		if item.MaxLength == nil || *item.MaxLength != maxUnitKeyBytes {
			t.Errorf("spec.units item maxLength = %v, want %d", item.MaxLength, maxUnitKeyBytes)
		}
		if !admitsString(*item, strings.Repeat("a", maxUnitKeyBytes)) {
			t.Errorf("spec.units rejects a %d-byte unit", maxUnitKeyBytes)
		}
		if admitsString(*item, strings.Repeat("a", maxUnitKeyBytes+1)) {
			t.Errorf("spec.units admits a %d-byte unit", maxUnitKeyBytes+1)
		}
		if !admitsString(*item, strings.Repeat("é", maxUnitKeyBytes/2)) {
			t.Errorf("spec.units rejects a %d-byte multi-byte unit", maxUnitKeyBytes)
		}
	}

	t.Run("manifest", func(t *testing.T) {
		check(t, achievementManifestSpec(t, achievementProgressContract.kind, achievementProgressContract.plural))
	})
	t.Run("crd", func(t *testing.T) { check(t, achievementCRDSpec(t, achievementProgressContract.kind)) })
}

// maxEventIDs and maxEventIDBytes are the pkg/achievements evaluator's
// bounds: one id per unit plus one per held tier, each a posted eventId.
const (
	maxEventIDs     = 210
	maxEventIDBytes = 64
)

func TestAchievementProgressEventIDsAreBounded(t *testing.T) {
	check := func(t *testing.T, spec apiextensionsv1.JSONSchemaProps) {
		ids := spec.Properties["eventIds"]
		if ids.Type != "array" {
			t.Fatalf("spec.eventIds has type %q, want array", ids.Type)
		}
		if ids.MaxItems == nil || *ids.MaxItems != maxEventIDs {
			t.Errorf("spec.eventIds maxItems = %v, want %d", ids.MaxItems, maxEventIDs)
		}
		if ids.MinItems != nil && *ids.MinItems != 0 {
			t.Errorf("spec.eventIds minItems = %d, want none: a fresh record has counted no event", *ids.MinItems)
		}
		if ids.Items == nil || ids.Items.Schema == nil {
			t.Fatal("spec.eventIds has no item schema")
		}
		item := ids.Items.Schema
		if item.Type != "string" {
			t.Errorf("spec.eventIds items have type %q, want string", item.Type)
		}
		if !admitsString(*item, strings.Repeat("e", maxEventIDBytes)) {
			t.Errorf("spec.eventIds rejects a %d-byte id", maxEventIDBytes)
		}
		for _, bad := range []string{"", strings.Repeat("e", maxEventIDBytes+1)} {
			if admitsString(*item, bad) {
				t.Errorf("spec.eventIds admits a %d-character id", len(bad))
			}
		}
	}

	t.Run("manifest", func(t *testing.T) {
		check(t, achievementManifestSpec(t, achievementProgressContract.kind, achievementProgressContract.plural))
	})
	t.Run("crd", func(t *testing.T) { check(t, achievementCRDSpec(t, achievementProgressContract.kind)) })
}

// achievementWriterVerbs pins the one role that grants verbs. The backend copy
// of this role granted permissionSet editor, because the App Platform
// reconciler then accepted only permissionSet role kinds and stopped
// reconciling the whole manifest on a verbs grant. Whether that still holds is
// an open decision in grafana-pathfinder-backend#181; until it is made, the
// grant may neither widen nor spread to another role.
var achievementWriterVerbs = map[string][]string{
	"AchievementAward":    {"get", "create"},
	"AchievementProgress": {"get", "create", "update"},
}

func TestAchievementWriterBindsToViewer(t *testing.T) {
	roles, bindings := assignmentRoles(t)

	const writer = "pathfinder-backend:achievement-writer"
	role, ok := roles[writer]
	if !ok {
		t.Fatal("achievement-writer role is missing")
	}

	got := map[string]manifestRoleKind{}
	for _, k := range role.Kinds {
		got[k.Kind] = k
	}
	if _, ok := got["AchievementAward"]; !ok {
		t.Fatal("achievement-writer must grant AchievementAward")
	}
	for kind, verbs := range achievementWriterVerbs {
		grant := got[kind]
		switch {
		case len(grant.Verbs) > 0 && grant.PermissionSet != "":
			t.Errorf("%s grants both verbs and a permissionSet, which are mutually exclusive", kind)
		case len(grant.Verbs) > 0 && !slices.Equal(grant.Verbs, verbs):
			t.Errorf("%s verbs = %v, want %v", kind, grant.Verbs, verbs)
		case len(grant.Verbs) == 0 && grant.PermissionSet != "editor":
			t.Errorf("%s permissionSet = %q, want editor", kind, grant.PermissionSet)
		}
	}
	if len(got) != 2 {
		t.Errorf("achievement-writer grants %d kinds, want 2", len(got))
	}
	boundOnlyTo(t, bindings, writer, "viewer")

	for name, role := range roles {
		if name == writer {
			continue
		}
		for _, k := range role.Kinds {
			if len(k.Verbs) > 0 {
				t.Errorf("role %s grants %s verbs %v: the App Platform reconciler accepted only permissionSet and stopped on verbs", name, k.Kind, k.Verbs)
			}
			if (k.Kind == "AchievementAward" || k.Kind == "AchievementProgress") && k.PermissionSet != "viewer" {
				t.Errorf("role %s grants %s %s: only achievement-writer may write", name, k.Kind, k.PermissionSet)
			}
		}
	}
}

// The fake API in pkg/resourceaccess enforces checked-in copies of these two
// schemas. A copy that falls behind kinds/ would let a store test pass against
// a schema the API server no longer serves.
func TestAchievementStoreFixturesMatchKinds(t *testing.T) {
	for kind, file := range map[string]string{
		achievementAwardContract.kind:    "achievementaward.crd.json",
		achievementProgressContract.kind: "achievementprogress.crd.json",
	} {
		t.Run(kind, func(t *testing.T) {
			raw, err := os.ReadFile(filepath.Join("..", "resourceaccess", "testdata", "achievements", file))
			if err != nil {
				t.Fatal(err)
			}
			var crd apiextensionsv1.CustomResourceDefinition
			if err := json.Unmarshal(raw, &crd); err != nil {
				t.Fatalf("unmarshaling %s: %v", file, err)
			}
			if len(crd.Spec.Versions) != 1 || crd.Spec.Versions[0].Schema == nil || crd.Spec.Versions[0].Schema.OpenAPIV3Schema == nil {
				t.Fatalf("%s must hold exactly one version with a schema", file)
			}
			fixture := crd.Spec.Versions[0].Schema.OpenAPIV3Schema.Properties
			generated := crdSchema(t, embeddedKindNamed(t, kind)).Properties
			for _, part := range []string{"spec", "status"} {
				if !reflect.DeepEqual(fixture[part], generated[part]) {
					t.Errorf("%s %s differs from kinds/: copy the generated schema into the fixture", file, part)
				}
			}
		})
	}
}
