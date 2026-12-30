package publiccontent

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"
)

const (
	packageTranslationTagMaxLength = 35
	packageTranslationsMaxCount    = 32
)

// packageLocaleTag mirrors LOCALE_TAG in src/lib/guide-content-file.ts; keep
// the two in sync. The classes are spelled out because (?i)[a-z] also matches
// a few letters outside ASCII.
var packageLocaleTag = regexp.MustCompile(
	`^([A-Za-z]{2,3})(?:-([A-Za-z]{4}))?(?:-([A-Za-z]{2}|[0-9]{3}))?((?:-(?:[A-Za-z0-9]{5,8}|[0-9][A-Za-z0-9]{3}))*)$`,
)

// packageTranslations reads the `translations` value of a repository entry. A
// value that is not an array of strings yields nil, so only that field is
// lost. In an array of strings, invalid tags are dropped and the rest keep
// their order, in canonical spelling and without duplicates.
func packageTranslations(raw json.RawMessage) []string {
	// Pointers tell a null element from an empty string.
	var values []*string
	if len(raw) == 0 || json.Unmarshal(raw, &values) != nil || slices.Contains(values, nil) {
		return nil
	}

	var tags []string
	for _, value := range values {
		tag := canonicalPackageLocaleTag(*value)
		if tag == "" || slices.Contains(tags, tag) {
			continue
		}
		tags = append(tags, tag)
		if len(tags) == packageTranslationsMaxCount {
			break
		}
	}
	return tags
}

// canonicalPackageLocaleTag mirrors canonicalLocaleTag in
// src/lib/guide-content-file.ts, with a length limit. It returns "" when tag
// is not valid.
func canonicalPackageLocaleTag(tag string) string {
	if len(tag) > packageTranslationTagMaxLength {
		return ""
	}
	match := packageLocaleTag.FindStringSubmatch(tag)
	if match == nil {
		return ""
	}
	language, script, region, variants := match[1], match[2], match[3], match[4]

	canonical := strings.ToLower(language)
	if script != "" {
		canonical += "-" + strings.ToUpper(script[:1]) + strings.ToLower(script[1:])
	}
	if region != "" {
		canonical += "-" + strings.ToUpper(region)
	}
	return canonical + strings.ToLower(variants)
}
