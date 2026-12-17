package main

import (
	"os"

	"github.com/grafana/grafana-app-sdk/logging"
	sdkplugin "github.com/grafana/grafana-app-sdk/plugin"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"

	"github.com/grafana/grafana-pathfinder-app/pkg/provider"
	"github.com/grafana/grafana-pathfinder-app/pkg/publiccontent"
)

func main() {
	// logging.DefaultLogger is a no-op until set; relay app-sdk logs through the plugin logger.
	logging.DefaultLogger = sdkplugin.NewLogger(log.DefaultLogger)

	const pluginID = "grafana-pathfinder-app"
	if err := sdkplugin.Run(
		provider.New(publiccontent.OnlineAssignmentSource(), publiccontent.InsightsOnlineAssignmentSource, publiccontent.ReadRecommendations, publiccontent.AchievementDefinitions()),
		sdkplugin.WithPluginID(pluginID),
		sdkplugin.WithAppFunc(publiccontent.NewPublicFeedInstance),
	); err != nil {
		log.DefaultLogger.Error(err.Error())
		os.Exit(1)
	}
}
