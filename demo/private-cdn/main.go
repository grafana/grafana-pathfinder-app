package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const cataloguePath = "/internal/packages/catalogue.json"

type guideEntry struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

var guideID = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,127}$`)

func main() {
	secret := os.Getenv("PATHFINDER_DEMO_SIGNING_KEY")
	if len(secret) < 32 {
		log.Fatal("set a signing key of at least 32 bytes")
	}
	// The local Docker mock serves repo-visible fixtures through a loopback-published port.
	// Production uses HTTPS Fastly.
	// nosemgrep: go.lang.security.audit.net.use-tls.use-tls
	log.Fatal(http.ListenAndServe(":8765", privateCDNHandler([]byte(secret), os.DirFS("/demo/guides"), time.Now)))
}

func privateCDNHandler(secret []byte, guides fs.FS, now func() time.Time) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/internal/packages/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		origin := r.Header.Get("Origin")
		if origin == "http://localhost:3000" || origin == "http://127.0.0.1:3000" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
		}
		path := r.URL.Path
		id, isGuide := strings.CutPrefix(path, "/internal/packages/")
		if isGuide {
			id, isGuide = strings.CutSuffix(id, "/content.json")
		}
		if r.Method != http.MethodGet || r.URL.EscapedPath() != path || r.URL.RawPath != "" || path != cataloguePath && (!isGuide || !guideID.MatchString(id)) {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		query := r.URL.Query()
		if len(query) != 3 || len(query["e"]) != 1 || len(query["k"]) != 1 || len(query["s"]) != 1 || query.Get("k") != "local-v1" {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		expiry, err := strconv.ParseInt(query.Get("e"), 10, 64)
		current := now().Unix()
		if err != nil || expiry <= current || expiry > current+60 {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		mac := hmac.New(sha256.New, secret)
		_, _ = mac.Write([]byte(path + "\n" + query.Get("e") + "\n" + query.Get("k")))
		actual, err := hex.DecodeString(query.Get("s"))
		if err != nil || !hmac.Equal(actual, mac.Sum(nil)) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		if path == cataloguePath {
			entries, err := catalogueEntries(guides)
			if err != nil {
				http.Error(w, "catalogue unavailable", http.StatusServiceUnavailable)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(entries)
			return
		}
		content, err := fs.ReadFile(guides, id+"/content.json")
		if err != nil {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(content)
	})
	return mux
}

func catalogueEntries(guides fs.FS) ([]guideEntry, error) {
	entries := []guideEntry{}
	dirs, err := fs.ReadDir(guides, ".")
	if err != nil {
		return nil, err
	}
	for _, dir := range dirs {
		if !dir.IsDir() || !guideID.MatchString(dir.Name()) {
			continue
		}
		content, err := fs.ReadFile(guides, dir.Name()+"/content.json")
		if err != nil {
			return nil, err
		}
		var guide guideEntry
		if err := json.Unmarshal(content, &guide); err != nil || guide.ID != dir.Name() || guide.Title == "" {
			return nil, fs.ErrInvalid
		}
		entries = append(entries, guide)
	}
	return entries, nil
}
