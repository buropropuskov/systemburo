package services

import (
	"encoding/json"
	"testing"

	"systemburo/internal/config"
	"systemburo/internal/models"

	"github.com/stretchr/testify/require"
)

func TestUploadSettingsSeparateApplicationFiles(t *testing.T) {
	cfg := &config.Config{
		UploadMaxFileSize:       3 << 20,
		ApplicationFileMaxCount: 7,
		ApplicationFileMaxTotal: 12 << 20,
		UploadAllowedImageTypes: []string{"image/png", "image/gif", "image/*"},
		UploadAllowedDocTypes: []string{
			"application/pdf", "image/png", "application/unknown",
			"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
			"application/vnd.openxmlformats-officedocument.presentationml.presentation",
		},
	}
	s := &settingsService{
		cache: map[string]models.SystemSetting{
			"upload.max_file_size": {Value: "5242880"},
		},
		fileLimits: newApplicationFileLimits(cfg),
	}
	response, err := s.GetUploadSettings(t.Context())
	require.NoError(t, err)
	require.Equal(t, int64(5242880), response["max_file_size"])
	body, err := json.Marshal(response)
	require.NoError(t, err)
	require.JSONEq(t, `{
		"max_file_size": 5242880,
		"application_files": {
			"max_count": 7,
			"max_total_bytes": 12582912,
			"max_file_bytes": 3145728,
			"accepted_mime_types": [
				"image/png", "image/gif", "application/pdf",
				"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
				"application/vnd.openxmlformats-officedocument.presentationml.presentation"
			]
		}
	}`, string(body))
}

func TestApplicationFileLimitsEmptyTypes(t *testing.T) {
	limits := newApplicationFileLimits(&config.Config{})
	require.Equal(t, []string{}, limits.AcceptedMIMETypes)
}
