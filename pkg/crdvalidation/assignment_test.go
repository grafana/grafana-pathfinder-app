package crdvalidation

import (
	"maps"
	"slices"
	"strings"
	"testing"

	apiextensionsv1 "k8s.io/apiextensions-apiserver/pkg/apis/apiextensions/v1"
)

// These tests pin the Assignment contract. The generated schema and roles are
// what the API server enforces, so the field list, optionality, and RBAC
// binding are close to one-way doors.

const assignmentKind = "Assignment"

func assignmentManifestKind(t *testing.T) (spec, status apiextensionsv1.JSONSchemaProps) {
	t.Helper()

	kind := manifestFileKindNamed(t, assignmentKind)
	if kind.Plural != "Assignments" {
		t.Fatalf("Assignment plural is %q, want Assignments — the plugin lists resource \"assignments\"", kind.Plural)
	}
	spec, ok := kind.Schemas["spec"]
	if !ok {
		t.Fatal("Assignment has no spec schema")
	}
	status, ok = kind.Schemas["status"]
	if !ok {
		t.Fatal("Assignment has no status schema — satisfied must live on the status subresource")
	}
	return spec, status
}

func TestAssignmentSpecContract(t *testing.T) {
	spec, _ := assignmentManifestKind(t)

	// Required: identity, target (type+id), provenance, lifecycle, schemaVersion.
	// Optional: bounds and provenance the writer may omit, plus targetSource
	// for pair-identity targets.
	required := []string{"userId", "targetType", "targetId", "ruleId", "assignedAt", "lifecycle", "schemaVersion"}
	optional := []string{"trackId", "targetSource", "ruleRevision", "assignedBy", "dueAt", "acceptCompletionsFrom", "withdrawnAt"}
	want := append(append([]string{}, required...), optional...)
	slices.Sort(want)
	if got := slices.Sorted(maps.Keys(spec.Properties)); !slices.Equal(got, want) {
		t.Fatalf("Assignment spec fields differ from the contract: got %v, want %v", got, want)
	}

	requiredSet := map[string]bool{}
	for _, name := range spec.Required {
		requiredSet[name] = true
	}
	for _, name := range required {
		if !requiredSet[name] {
			t.Errorf("spec.%s must be required", name)
		}
	}
	for _, name := range optional {
		if requiredSet[name] {
			t.Errorf("spec.%s must remain optional: absent is a real meaning (no bound, no track, no withdrawal)", name)
		}
		if spec.Properties[name].Default != nil {
			t.Errorf("spec.%s must not carry a default: defaulting would invent a deadline, track, or withdrawal the writer did not send", name)
		}
	}

	for name, prop := range spec.Properties {
		if prop.Description == "" {
			t.Errorf("%s must retain its API description in the manifest", name)
		}
	}

	lifecycle := spec.Properties["lifecycle"]
	gotEnum := make([]string, 0, len(lifecycle.Enum))
	for _, v := range lifecycle.Enum {
		gotEnum = append(gotEnum, string(v.Raw))
	}
	if want := []string{`"active"`, `"withdrawn"`}; !slices.Equal(gotEnum, want) {
		t.Errorf("lifecycle enum = %v, want %v", gotEnum, want)
	}

	targetType := spec.Properties["targetType"]
	gotTarget := make([]string, 0, len(targetType.Enum))
	for _, v := range targetType.Enum {
		gotTarget = append(gotTarget, string(v.Raw))
	}
	if want := []string{`"path"`, `"guide"`}; !slices.Equal(gotTarget, want) {
		t.Errorf("targetType enum = %v, want [path guide] — a singleton collapses to a free-form string; expand the enum to add a kind", gotTarget)
	}
	if targetType.Default != nil {
		t.Error("targetType must not default: absent-means-path collides with a mixed population")
	}

	schemaVersion := spec.Properties["schemaVersion"]
	if schemaVersion.Type != "integer" || schemaVersion.Minimum == nil || *schemaVersion.Minimum != 1 {
		t.Errorf("schemaVersion must be an integer >= 1, got type %q minimum %v", schemaVersion.Type, schemaVersion.Minimum)
	}

	// The target is (targetType, targetId). A parallel pathId/guideId, or a
	// nested target object, would be a breaking addition after this CRD ships.
	for _, forbidden := range []string{"pathId", "guideId", "documentId", "target"} {
		if _, exists := spec.Properties[forbidden]; exists {
			t.Errorf("spec.%s must not exist: the target is (targetType, targetId), two flat scalars", forbidden)
		}
	}
}

func TestAssignmentSatisfiedLivesInStatus(t *testing.T) {
	spec, status := assignmentManifestKind(t)

	if _, exists := spec.Properties["satisfied"]; exists {
		t.Error("satisfied must not live in spec: a spec grant would then let a user withdraw their own obligation")
	}

	prop, ok := status.Properties["satisfied"]
	if !ok {
		t.Fatal("status.satisfied is missing — the dashboard cache has nowhere to land")
	}
	if prop.Type != "boolean" {
		t.Errorf("status.satisfied has type %q, want boolean", prop.Type)
	}
	if slices.Contains(status.Required, "satisfied") {
		t.Error("status.satisfied must be optional so a create that omits status is still valid")
	}
	if prop.Default != nil {
		t.Error("status.satisfied must not default: false would collapse 'not yet evaluated' into 'evaluated and unmet'")
	}
}

func assignmentRoles(t *testing.T) (roles map[string]manifestRole, bindings map[string][]string) {
	t.Helper()
	manifest := readManifestFile(t)
	return manifest.Spec.Roles, manifest.Spec.RoleBindings
}

func boundOnlyTo(t *testing.T, bindings map[string][]string, role, group string) {
	t.Helper()
	if !slices.Contains(bindings[group], role) {
		t.Errorf("%s must bind to %s", role, group)
	}
	for name, bound := range bindings {
		if name == group {
			continue
		}
		if slices.Contains(bound, role) {
			t.Errorf("%s is inherited via %s; do not also bind it to %s", role, group, name)
		}
	}
}

func TestAssignmentReaderIsViewerOnlyAndUnbound(t *testing.T) {
	roles, bindings := assignmentRoles(t)

	const reader = "pathfinder-backend:assignment-reader"
	role, ok := roles[reader]
	if !ok {
		t.Fatal("assignment-reader role is missing")
	}
	if len(role.Kinds) != 1 || role.Kinds[0].Kind != "Assignment" || role.Kinds[0].PermissionSet != "viewer" {
		t.Errorf("assignment-reader must be viewer-only on Assignment, got %+v", role.Kinds)
	}
	// assignment-writer, bound to viewer, already includes these reads. The role
	// stays so a service account can hold it alone; removing it would drop that
	// grant from every stack that assigned it.
	for group, bound := range bindings {
		if slices.Contains(bound, reader) {
			t.Errorf("%s is redundant with assignment-writer; do not bind it to %s", reader, group)
		}
	}
}

func TestNoRoleIsSubresourceOnly(t *testing.T) {
	roles, _ := assignmentRoles(t)

	// A role kind is a bare kind name. A role of only subresource kinds grants
	// nothing, so it is skipped when roles are registered and never exists.
	for name, role := range roles {
		if !slices.ContainsFunc(role.Kinds, func(k manifestRoleKind) bool { return !strings.Contains(k.Kind, "/") }) {
			t.Errorf("role %s lists only subresource kinds %+v, so it grants nothing", name, role.Kinds)
		}
	}
}

func TestAssignmentWriterBindsToViewer(t *testing.T) {
	roles, bindings := assignmentRoles(t)

	const writer = "pathfinder-backend:assignment-writer"
	role, ok := roles[writer]
	if !ok {
		t.Fatal("assignment-writer role is missing")
	}

	// editor grants delete on Assignment, which is more than intended — an
	// Assignment must never be deleted, only withdrawn. That invariant is
	// enforced elsewhere, not by this role.
	got := map[string]string{}
	for _, k := range role.Kinds {
		got[k.Kind] = k.PermissionSet
	}
	if got["Assignment"] != "editor" {
		t.Errorf("assignment-writer Assignment permissionSet = %q, want editor", got["Assignment"])
	}
	if len(got) != 1 {
		t.Errorf("assignment-writer must grant only Assignment, got %+v", role.Kinds)
	}
	boundOnlyTo(t, bindings, writer, "viewer")

	for name, role := range roles {
		if name == writer {
			continue
		}
		for _, k := range role.Kinds {
			if k.Kind == "Assignment" && k.PermissionSet != "viewer" {
				t.Errorf("role %s grants Assignment %s: only assignment-writer may write spec", name, k.PermissionSet)
			}
		}
	}
}

func TestAssignmentCRDSchemaResolves(t *testing.T) {
	if _, ok := crdSchema(t, embeddedKindNamed(t, assignmentKind)).Properties["status"]; !ok {
		t.Fatal("Assignment CRD schema has no status: the satisfied cache has no subresource to land on")
	}
}
