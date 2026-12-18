package provider

import (
	"context"
	"testing"

	authlib "github.com/grafana/authlib/types"
)

type guideTestIdentity struct {
	routeCaller
	email    string
	verified bool
	kind     authlib.IdentityType
}

func (i guideTestIdentity) GetEmail() string       { return i.email }
func (i guideTestIdentity) GetEmailVerified() bool { return i.verified }
func (i guideTestIdentity) GetIdentityType() authlib.IdentityType {
	if i.kind != "" {
		return i.kind
	}
	return authlib.TypeUser
}

func guideCaller(subject, namespace, email, token string, verified bool) context.Context {
	identity := guideTestIdentity{
		routeCaller: routeCaller{adminIdentity{
			completionIdentity: completionIdentity{testIdentity{namespace: namespace}, subject},
			idToken:            token,
		}},
		email: email, verified: verified,
	}
	return authlib.WithAuthInfo(context.Background(), identity)
}

func TestPrivateGuideEmailAllowed(t *testing.T) {
	for _, tc := range []struct {
		name      string
		ctx       context.Context
		namespace string
		allowed   bool
	}{
		{name: "verified email", ctx: guideCaller("user:1", "stacks-1", "jack@grafana.com", "verified-token", true), namespace: "stacks-1", allowed: true},
		{name: "case insensitive domain", ctx: guideCaller("user:2", "stacks-2", "jack@GRAFANA.COM", "verified-token", true), namespace: "stacks-2", allowed: true},
		{name: "unverified email", ctx: guideCaller("user:1", "stacks-1", "jack@grafana.com", "verified-token", false), namespace: "stacks-1"},
		{name: "other domain", ctx: guideCaller("user:1", "stacks-1", "jack@example.com", "verified-token", true), namespace: "stacks-1"},
		{name: "subdomain", ctx: guideCaller("user:1", "stacks-1", "jack@team.grafana.com", "verified-token", true), namespace: "stacks-1"},
		{name: "suffix", ctx: guideCaller("user:1", "stacks-1", "jack@grafana.com.evil", "verified-token", true), namespace: "stacks-1"},
		{name: "extra at sign", ctx: guideCaller("user:1", "stacks-1", "jack@evil@grafana.com", "verified-token", true), namespace: "stacks-1"},
		{name: "empty local part", ctx: guideCaller("user:1", "stacks-1", "@grafana.com", "verified-token", true), namespace: "stacks-1"},
		{name: "no email", ctx: guideCaller("user:1", "stacks-1", "", "verified-token", true), namespace: "stacks-1"},
		{name: "no token", ctx: guideCaller("user:1", "stacks-1", "jack@grafana.com", "", true), namespace: "stacks-1"},
		{name: "no subject", ctx: guideCaller("", "stacks-1", "jack@grafana.com", "verified-token", true), namespace: "stacks-1"},
		{name: "wrong namespace", ctx: guideCaller("user:1", "stacks-2", "jack@grafana.com", "verified-token", true), namespace: "stacks-1"},
		{name: "wildcard namespace", ctx: guideCaller("user:1", "*", "jack@grafana.com", "verified-token", true), namespace: "*"},
		{name: "missing identity", ctx: context.Background(), namespace: "stacks-1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if allowed := privateGuideEmailAllowed(tc.ctx, tc.namespace); allowed != tc.allowed {
				t.Fatalf("allowed=%t, want %t", allowed, tc.allowed)
			}
		})
	}
	ctx := authlib.WithAuthInfo(context.Background(), guideTestIdentity{
		routeCaller: routeCaller{adminIdentity{completionIdentity: completionIdentity{testIdentity{namespace: "stacks-1"}, "sa:1"}, idToken: "verified-token"}},
		email:       "jack@grafana.com", verified: true, kind: authlib.TypeServiceAccount,
	})
	if privateGuideEmailAllowed(ctx, "stacks-1") {
		t.Fatal("service account was allowed")
	}
}
