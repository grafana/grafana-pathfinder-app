package services

import (
	"context"
	"errors"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
)

func TestAssignmentSyncSkipsSatisfiedAndUnrelated(t *testing.T) {
	done := true
	for _, rec := range []Assignment{
		{Name: "already-satisfied", TargetType: "guide", TargetID: "mine", TargetSource: "bundled", StatusSatisfied: &done},
		{Name: "different-guide", TargetType: "guide", TargetID: "other", TargetSource: "bundled"},
	} {
		t.Run(rec.Name, func(t *testing.T) {
			ev := &ObligationEvaluator{Context: context.Background(), Logger: log.DefaultLogger}
			SyncSatisfiedAssignments([]Assignment{rec}, CompletionRecord{GuideID: "mine", GuideSource: "bundled"}, ev, func() ([]CompletionRecord, error) {
				t.Fatal("read completion history for an ineligible assignment")
				return nil, nil
			}, func(Assignment) { t.Fatal("marked ineligible assignment") }, log.DefaultLogger)
		})
	}
}

func TestCustomPathWithDraftMemberStaysUnresolved(t *testing.T) {
	resolve := CustomPathGuides([]CatalogueEntry{{ID: "path", Status: "published", Manifest: &CatalogueManifest{Type: "path", Milestones: []string{"member"}}}, {ID: "member", Status: "draft", Manifest: &CatalogueManifest{Type: "guide"}}}, log.DefaultLogger)
	guides, found, err := resolve(context.Background(), "path", "", "app-platform")
	if !found || err != nil || len(guides) != 0 {
		t.Fatalf("guides=%v found=%v error=%v", guides, found, err)
	}
}

func TestCustomPathWithManifestlessPublishedMember(t *testing.T) {
	entries := []CatalogueEntry{
		{
			ID:     "path",
			Status: "published",
			Manifest: &CatalogueManifest{
				Type:       "path",
				Milestones: []string{"manifested", "manifestless"},
				Tracks: []CatalogueTrack{
					{TrackID: "ops", Guides: []string{"manifested", "manifestless"}},
				},
			},
		},
		{ID: "manifested", Status: "published", Manifest: &CatalogueManifest{Type: "guide"}},
		{ID: "manifestless", Status: "published"},
	}
	resolve := CustomPathGuides(entries, log.DefaultLogger)
	ev := &ObligationEvaluator{Context: context.Background(), Logger: log.DefaultLogger, Sources: []PathGuideSource{resolve}}

	oneCompletion := []CompletionRecord{
		{GuideID: "manifested", GuideSource: "app-platform", CompletedAt: "2026-02-01T00:00:00Z", CompletionPercent: 100},
	}
	bothCompletions := []CompletionRecord{
		{GuideID: "manifested", GuideSource: "app-platform", CompletedAt: "2026-02-01T00:00:00Z", CompletionPercent: 100},
		{GuideID: "manifestless", GuideSource: "app-platform", CompletedAt: "2026-02-01T00:01:00Z", CompletionPercent: 100},
	}
	wrongSourceCompletions := []CompletionRecord{
		{GuideID: "manifested", GuideSource: "app-platform", CompletedAt: "2026-02-01T00:00:00Z", CompletionPercent: 100},
		{GuideID: "manifestless", GuideSource: "bundled", CompletedAt: "2026-02-01T00:01:00Z", CompletionPercent: 100},
	}

	for _, trackID := range []string{"", "ops"} {
		asg := Assignment{TargetType: "path", TargetID: "path", TargetSource: "app-platform", TrackID: trackID}

		guides, err := ev.GuideProgress(asg, oneCompletion)
		if err != nil || len(guides) != 2 || SatisfiedFromGuides(guides) {
			t.Fatalf("track=%q after one completion: guides=%+v err=%v", trackID, guides, err)
		}

		guides, err = ev.GuideProgress(asg, bothCompletions)
		if err != nil || !SatisfiedFromGuides(guides) {
			t.Fatalf("track=%q after both completions: guides=%+v err=%v", trackID, guides, err)
		}

		guides, err = ev.GuideProgress(asg, wrongSourceCompletions)
		if err != nil || SatisfiedFromGuides(guides) {
			t.Fatalf("track=%q wrong source granted credit: guides=%+v err=%v", trackID, guides, err)
		}
	}

	if guides, err := ev.GuideProgress(Assignment{TargetType: "path", TargetID: "path", TargetSource: "app-platform", TrackID: "unknown"}, bothCompletions); err != nil || guides != nil {
		t.Fatalf("unknown track resolved: guides=%+v err=%v", guides, err)
	}

	draftEntries := []CatalogueEntry{
		entries[0],
		entries[1],
		{ID: "manifestless", Status: "draft"},
	}
	draftResolve := CustomPathGuides(draftEntries, log.DefaultLogger)
	if guides, found, err := draftResolve(context.Background(), "path", "", "app-platform"); !found || err != nil || len(guides) != 0 {
		t.Fatalf("draft manifestless member resolved: guides=%+v found=%v err=%v", guides, found, err)
	}

	missingResolve := CustomPathGuides(entries[:2], log.DefaultLogger)
	if guides, found, err := missingResolve(context.Background(), "path", "", "app-platform"); !found || err != nil || len(guides) != 0 {
		t.Fatalf("missing member resolved: guides=%+v found=%v err=%v", guides, found, err)
	}
}

func TestBundledPathIndexFailureAndUncheckableAssignment(t *testing.T) {
	indexErr := errors.New("index unavailable")
	resolve := BundledPathGuides(log.DefaultLogger, func() ([]BundledPath, error) { return []BundledPath{{ID: "path", URL: "index"}}, nil }, func(context.Context, string) ([]string, error) { return nil, indexErr })
	_, found, err := resolve(context.Background(), "path", "", "bundled")
	if !found || !errors.Is(err, indexErr) {
		t.Fatalf("found=%v error=%v", found, err)
	}
	rows := ShapeAssignments(log.DefaultLogger, []Assignment{{TargetType: "path", TargetID: "path"}}, func(Assignment) ([]AssignmentGuideEntry, error) { return nil, ErrAssignmentUncheckable })
	if len(rows) != 0 {
		t.Fatal("uncheckable assignment reported as unmet")
	}
}
