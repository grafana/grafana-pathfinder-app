package provider

import (
	"testing"

	"github.com/grafana/grafana-app-sdk/app"
	"github.com/grafana/grafana-pathfinder-app/pkg/generated/manifestdata"
	"github.com/stretchr/testify/require"
)

func TestManifestLearningAdminRole(t *testing.T) {
	data := manifestdata.LocalManifest().ManifestData
	admin := data.Roles["pathfinder-backend:learning-admin"]
	require.Equal(t, "Learning admin", admin.Title)
	require.Equal(t, []app.ManifestRoleKind{{Kind: "Assignment", Verbs: []string{"get", "list", "create", "update"}}}, admin.Kinds)
	require.Contains(t, data.RoleBindings.Admin, "pathfinder-backend:learning-admin")
	require.NotContains(t, data.RoleBindings.Viewer, "pathfinder-backend:learning-admin")
	require.NotContains(t, data.RoleBindings.Editor, "pathfinder-backend:learning-admin")
}

var permissionSetVerbs = map[string][]string{
	"viewer": {"get", "list", "watch"},
	"editor": {"get", "list", "watch", "create", "update", "patch", "delete"},
	"admin":  {"get", "list", "watch", "create", "update", "patch", "delete"},
}

func TestManifestViewerCannotWriteAssignments(t *testing.T) {
	data := manifestdata.LocalManifest().ManifestData
	verbs := map[string]bool{}
	for _, name := range data.RoleBindings.Viewer {
		for _, kind := range data.Roles[name].Kinds {
			if kind.Kind != "Assignment" {
				continue
			}
			granted := kind.Verbs
			if kind.PermissionSet != nil {
				granted = permissionSetVerbs[*kind.PermissionSet]
				require.NotNil(t, granted, "unknown permission set %q", *kind.PermissionSet)
			}
			for _, verb := range granted {
				verbs[verb] = true
			}
		}
	}
	require.NotContains(t, data.RoleBindings.Viewer, "pathfinder-backend:assignment-writer")
	require.Contains(t, data.RoleBindings.Viewer, "pathfinder-backend:assignment-reader")
	require.True(t, verbs["get"] && verbs["list"], "viewer must keep Assignment get and list: %v", verbs)
	for _, verb := range []string{"create", "update", "delete", "patch"} {
		require.False(t, verbs[verb], "viewer must not hold Assignment %s", verb)
	}
	require.Contains(t, data.Roles, "pathfinder-backend:assignment-writer")
}
