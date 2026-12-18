package provider

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	authlib "github.com/grafana/authlib/types"
	"github.com/grafana/grafana-app-sdk/app"
	"github.com/grafana/grafana-app-sdk/simple"
	"github.com/grafana/grafana-pathfinder-app/pkg/services"
)

type privateGuideSigner struct {
	baseURL string
	keyID   string
	secret  []byte
	now     func() time.Time
}

func privateGuideSignConfig() (*privateGuideSigner, error) {
	baseURL := os.Getenv("GF_PLUGIN_PRIVATE_CDN_BASE_URL")
	keyID := os.Getenv("GF_PLUGIN_PRIVATE_CDN_KEY_ID")
	secret := os.Getenv("GF_PLUGIN_PRIVATE_CDN_SIGNING_KEY")
	if baseURL == "" && keyID == "" && secret == "" && os.Getenv("GF_PLUGIN_PRIVATE_CDN_ORIGIN_URL") == "" {
		return nil, nil
	}
	if baseURL == "" || keyID == "" || strings.ContainsAny(keyID, "&=?/#") {
		return nil, errors.New("private guide signer requires a CDN URL and key ID")
	}
	if secret == "" {
		return nil, errors.New("private CDN signing key is absent")
	}
	if len(secret) < 32 {
		return nil, errors.New("private CDN signing key is too short")
	}
	parsed, err := url.Parse(baseURL)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" || parsed.Path != "" || parsed.RawPath != "" {
		return nil, errors.New("invalid private CDN URL")
	}
	ip := net.ParseIP(parsed.Hostname())
	localHTTP := parsed.Scheme == "http" && (parsed.Hostname() == "localhost" || ip != nil && ip.IsLoopback())
	if parsed.Scheme != "https" && !localHTTP {
		return nil, errors.New("private CDN URL must use HTTPS or loopback HTTP")
	}
	return &privateGuideSigner{baseURL: parsed.String(), keyID: keyID, secret: []byte(secret), now: time.Now}, nil
}

func (s *privateGuideSigner) sign(guide string) (string, int64) {
	return s.signedPath("/internal/packages/" + guide + "/content.json")
}

func (s *privateGuideSigner) signedPath(path string) (string, int64) {
	expires := s.now().Add(55 * time.Second).Unix()
	text := strconv.FormatInt(expires, 10)
	mac := hmac.New(sha256.New, s.secret)
	_, _ = mac.Write([]byte(path + "\n" + text + "\n" + s.keyID))
	return s.baseURL + path + "?e=" + text + "&k=" + url.QueryEscape(s.keyID) + "&s=" + hex.EncodeToString(mac.Sum(nil)), expires
}

func privateGuideSignHandler(catalogue *privateGuideCatalogue, configErr error, signer *privateGuideSigner) simple.AppCustomRouteHandler {
	limiter := services.NewUserRateLimiter(20, 1, time.Now)
	return func(ctx context.Context, w app.CustomRouteResponseWriter, req *app.CustomRouteRequest) error {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		fail := func(code int, reason string) error {
			w.WriteHeader(code)
			return json.NewEncoder(w).Encode(map[string]string{"error": reason})
		}
		namespace, err := callerNamespace(ctx, req.ResourceIdentifier.Namespace)
		if err != nil {
			return fail(http.StatusForbidden, "identity-unavailable")
		}
		if req.Method != http.MethodPost || req.URL != nil && (req.URL.RawQuery != "" || req.URL.RawPath != "") {
			return fail(http.StatusBadRequest, "invalid-request")
		}
		if !privateGuideEmailAllowed(ctx, namespace) {
			return fail(http.StatusForbidden, "private-guide-denied")
		}
		identity, _ := authlib.AuthInfoFrom(ctx)
		if allowed, retry := limiter.Allow(namespace + "\x00" + identity.GetSubject()); !allowed {
			w.Header().Set("Retry-After", strconv.Itoa(max(1, int(math.Ceil(retry.Seconds())))))
			return fail(http.StatusTooManyRequests, "rate-limited")
		}
		if configErr != nil || signer == nil || catalogue == nil {
			return fail(http.StatusServiceUnavailable, "signing-unavailable")
		}
		if req.Body == nil {
			return fail(http.StatusBadRequest, "invalid-request")
		}
		body, err := io.ReadAll(io.LimitReader(req.Body, 1025))
		if err != nil || len(body) > 1024 {
			return fail(http.StatusBadRequest, "invalid-request")
		}
		var input struct {
			Guide string `json:"guide"`
		}
		decoder := json.NewDecoder(bytes.NewReader(body))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&input) != nil || decoder.Decode(new(any)) != io.EOF || !privateGuideID.MatchString(input.Guide) {
			return fail(http.StatusBadRequest, "invalid-request")
		}
		guides, err := catalogue.load(ctx)
		if err != nil {
			return fail(http.StatusServiceUnavailable, "catalogue-unavailable")
		}
		listed := false
		for _, guide := range guides {
			if guide.ID == input.Guide {
				listed = true
				break
			}
		}
		if !listed {
			return fail(http.StatusForbidden, "private-guide-denied")
		}
		link, expires := signer.sign(input.Guide)
		return json.NewEncoder(w).Encode(map[string]any{"url": link, "expiresAt": expires})
	}
}
