package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func writeGuide(t *testing.T, root, id, title string) {
	t.Helper()
	dir := filepath.Join(root, id)
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(map[string]string{"id": id, "title": title})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "content.json"), body, 0600); err != nil {
		t.Fatal(err)
	}
}

func signedPath(secret []byte, path string, expiry int64) string {
	text := strconv.FormatInt(expiry, 10)
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte(path + "\n" + text + "\nlocal-v1"))
	return path + "?e=" + text + "&k=local-v1&s=" + hex.EncodeToString(mac.Sum(nil))
}

func TestPrivateCDNRequiresAValidUnexpiredPathSignature(t *testing.T) {
	secret := []byte(strings.Repeat("a", 64))
	const now = int64(2000000000)
	const path = "/internal/packages/builders-observability-foundations/content.json"
	root := t.TempDir()
	writeGuide(t, root, "builders-observability-foundations", "Observability Foundations")
	handler := privateCDNHandler(secret, os.DirFS(root), func() time.Time { return time.Unix(now, 0) })
	signed := func(expiry int64) string { return signedPath(secret, path, expiry) }
	for _, tc := range []struct {
		name   string
		url    string
		status int
	}{
		{name: "signed", url: signed(now + 55), status: http.StatusOK},
		{name: "unsigned", url: path, status: http.StatusForbidden},
		{name: "expired", url: signed(now - 1), status: http.StatusForbidden},
		{name: "too far in future", url: signed(now + 61), status: http.StatusForbidden},
		{name: "changed signature", url: strings.Replace(signed(now+55), "&s=", "&s=00", 1), status: http.StatusForbidden},
		{name: "duplicate expiry", url: signed(now+55) + "&e=1", status: http.StatusForbidden},
		{name: "changed path", url: strings.Replace(signed(now+55), "content.json", "manifest.json", 1), status: http.StatusNotFound},
		{name: "unsigned catalogue", url: cataloguePath, status: http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, tc.url, nil))
			if recorder.Code != tc.status {
				t.Fatalf("status=%d want=%d", recorder.Code, tc.status)
			}
			if tc.status != http.StatusOK && strings.Contains(recorder.Body.String(), "Observability") {
				t.Fatal("denial exposed content")
			}
		})
	}
}

func TestCatalogueTracksGuideFiles(t *testing.T) {
	secret := []byte(strings.Repeat("a", 64))
	const now = int64(2000000000)
	root := t.TempDir()
	writeGuide(t, root, "first", "First")
	handler := privateCDNHandler(secret, os.DirFS(root), func() time.Time { return time.Unix(now, 0) })
	get := func() []struct {
		ID string `json:"id"`
	} {
		t.Helper()
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, signedPath(secret, cataloguePath, now+55), nil))
		if recorder.Code != http.StatusOK {
			t.Fatalf("catalogue status=%d body=%s", recorder.Code, recorder.Body.String())
		}
		var entries []struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(recorder.Body.Bytes(), &entries); err != nil {
			t.Fatal(err)
		}
		return entries
	}
	if got := get(); len(got) != 1 || got[0].ID != "first" {
		t.Fatalf("initial catalogue=%v", got)
	}
	writeGuide(t, root, "second", "Second")
	if got := get(); len(got) != 2 || got[1].ID != "second" {
		t.Fatalf("updated catalogue=%v", got)
	}
}
