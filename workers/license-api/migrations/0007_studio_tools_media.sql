-- Migration 0007: Add slide thumbnails and YouTube tutorial metadata to studio_tools
ALTER TABLE studio_tools ADD COLUMN thumbnails_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE studio_tools ADD COLUMN youtube_url TEXT;
ALTER TABLE studio_tools ADD COLUMN help_description TEXT NOT NULL DEFAULT '';
