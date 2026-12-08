package provider

import (
	"context"
	"strings"

	authlib "github.com/grafana/authlib/types"
)

func privateGuideEmailAllowed(ctx context.Context, namespace string) bool {
	identity, ok := authlib.AuthInfoFrom(ctx)
	if !ok || identity == nil || namespace == "" || namespace == "*" || identity.GetNamespace() != namespace || identity.GetIdentityType() != authlib.TypeUser || identity.GetSubject() == "" || (identity.GetIDToken() == "" && identity.GetAccessToken() == "") || !identity.GetEmailVerified() {
		return false
	}
	local, domain, found := strings.Cut(identity.GetEmail(), "@")
	return found && local != "" && !strings.Contains(local, "@") && strings.EqualFold(domain, "grafana.com")
}
