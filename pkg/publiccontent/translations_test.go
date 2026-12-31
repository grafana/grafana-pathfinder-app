package publiccontent

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
)

func TestFetchAndParsePackageRepository_ReadsTranslations(t *testing.T) {
	fetcher, _ := stubFetcher(t, []byte(`{
		"absent":        {"path": "absent/v1", "title": "Absent"},
		"good":          {"path": "good/v1", "title": "Good", "translations": ["ja", "pt-br"]},
		"number":        {"path": "number/v1", "title": "Number", "translations": 5},
		"mixed":         {"path": "mixed/v1", "title": "Mixed", "translations": ["ja", 7]},
		"null-element":  {"path": "null-element/v1", "title": "Null element", "translations": ["ja", null]},
		"null":          {"path": "null/v1", "title": "Null", "translations": null},
		"object":        {"path": "object/v1", "title": "Object", "translations": {"ja": true}},
		"string":        {"path": "string/v1", "title": "String", "translations": "ja"},
		"empty":         {"path": "empty/v1", "title": "Empty", "translations": []},
		"none-valid":    {"path": "none-valid/v1", "title": "None valid", "translations": ["", "json"]},
		"some-valid":    {"path": "some-valid/v1", "title": "Some valid", "translations": ["ja--JP", "de", "JA"]}
	}`), nil)
	withFetcherOverride(t, fetcher)

	resp, _, err := fetchAndParsePackageRepository(context.Background(), packageRepositoryURL)
	if err != nil {
		t.Fatalf("a malformed translations value failed the index: %v", err)
	}

	// nil means that the serialized entry must not have the field at all.
	want := map[string][]string{
		"absent":       nil,
		"good":         {"ja", "pt-BR"},
		"number":       nil,
		"mixed":        nil,
		"null-element": nil,
		"null":         nil,
		"object":       nil,
		"string":       nil,
		"empty":        nil,
		"none-valid":   nil,
		"some-valid":   {"de", "ja"},
	}
	if len(resp.Packages) != len(want) {
		t.Fatalf("got %d packages, want %d", len(resp.Packages), len(want))
	}
	for _, entry := range resp.Packages {
		if entry.Path != entry.ID+"/v1" || entry.Title == "" {
			t.Errorf("%s lost its other fields: %+v", entry.ID, entry)
		}
		if !slices.Equal(entry.Translations, want[entry.ID]) {
			t.Errorf("%s: translations = %q, want %q", entry.ID, entry.Translations, want[entry.ID])
		}
		body, err := json.Marshal(entry)
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Contains(string(body), `"translations"`); got != (want[entry.ID] != nil) {
			t.Errorf("%s: serialized as %s", entry.ID, body)
		}
	}
}

func TestPackageTranslations(t *testing.T) {
	// 35 characters: the longest tag that is accepted.
	longest := "en-aaaaaaaa-bbbbbbbb-cccccccc-ddddd"

	manyTags := make([]string, 0, packageTranslationsMaxCount+2)
	for i := range packageTranslationsMaxCount + 2 {
		manyTags = append(manyTags, fmt.Sprintf("en-%03d", i))
	}

	tests := []struct {
		name string
		tags []string
		want []string
	}{
		// The cases of the canonicalLocaleTag tests in src/lib/guide-content-file.test.ts.
		{"language", []string{"ja"}, []string{"ja"}},
		{"upper case language", []string{"JA"}, []string{"ja"}},
		{"script and region", []string{"zh-hant-tw"}, []string{"zh-Hant-TW"}},
		{"variant", []string{"de-CH-1996"}, []string{"de-CH-1996"}},
		{"empty", []string{""}, nil},
		{"one letter", []string{"j"}, nil},
		{"four letter language", []string{"json"}, nil},
		{"trailing hyphen", []string{"ja-"}, nil},
		{"leading hyphen", []string{"-ja"}, nil},
		{"double hyphen", []string{"ja--JP"}, nil},

		{"numeric region", []string{"es-419"}, []string{"es-419"}},
		{"upper case variant", []string{"sl-ROZAJ-1994"}, []string{"sl-rozaj-1994"}},
		{"surrounding space", []string{" ja", "ja\n"}, nil},
		{"Kelvin sign and long s are not ASCII letters", []string{"\u212ao", "\u017fv"}, nil},
		{"invalid tags are dropped in place", []string{"de", "json", "ja"}, []string{"de", "ja"}},
		{"duplicates after canonical spelling", []string{"ja", "pt-BR", "JA", "pt-br"}, []string{"ja", "pt-BR"}},
		{"longest tag", []string{longest}, []string{longest}},
		{"too long", []string{longest + "e", "ja"}, []string{"ja"}},
		{"more than the limit", manyTags, manyTags[:packageTranslationsMaxCount]},
		{
			"only different valid tags count towards the limit",
			append([]string{"json", "EN-000", "en-000"}, manyTags...),
			manyTags[:packageTranslationsMaxCount],
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			raw, err := json.Marshal(tt.tags)
			if err != nil {
				t.Fatal(err)
			}
			if got := packageTranslations(raw); !slices.Equal(got, tt.want) {
				t.Errorf("packageTranslations(%s) = %q, want %q", raw, got, tt.want)
			}
		})
	}
}
