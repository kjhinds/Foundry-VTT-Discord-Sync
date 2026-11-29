# Foundry VTT Discord Sync

Syncs posts from selected channels in Discord with journal entries in Foundry. Useful for creating Discord forum channels with NPCs, Quest Objectives, Locations, etc and syncing those into Foundry, or vice versa.

## Features

- Automatically syncs forum posts from a specified Discord channel
- Creates journal entries in Foundry VTT for each post
- Adds comments as pages within the journal entry
- Manual sync button for on-demand updates
- Configurable auto-sync interval

## Setup Instructions

1. **Create a Discord Bot:**
   - Go to [Discord Developer Portal](https://discord.com/developers/applications)
   - Create a new application
   - Navigate to "Bot" section and create a bot
   - Copy the bot token (you'll need this in Foundry settings)

2. **Configure Permissions:**
   - In your Discord server, ensure the bot has permissions to:
     - Read messages in the forum channel
     - View channels

3. **Install in Foundry VTT:**
   - Download or clone this repository
   - Place it in your Foundry's `systems` folder (if you're creating a system module) or `modules` folder (for modules)
   - Enable the module in Foundry's module settings

4. **Configure Module Settings:**
   - Navigate to Foundry VTT module settings for "Foundry VTT Discord Sync"
   - Enter:
     - Your Discord Bot Token
     - Guild ID (Discord server)
     - Forum Channel ID
     - Auto-sync frequency (minutes)

5. **Start Syncing:**
   - Enable auto-sync or use the manual sync button to manually trigger a synchronization

## Important Notes for Foundry VTT Installation

This is designed as a Foundry VTT module that should be placed in your Foundry's `modules` folder, not `systems`. The correct directory structure should look like:

```
your-foundry-installation/
├── modules/
│   └── foundry-vtt-discord-sync/
│       ├── module.json
│       ├── scripts/
│       │   └── initialize.js
│       └── styles/
│           └── style.css
```

## Usage

- When you enable auto-sync, it will run based on your configured interval
- Posts in your Discord forum channel will be converted into journal entries in Foundry
- Comments on each post become pages within that journal entry
- New posts and comments will be automatically synced to Foundry VTT

## Requirements

- Foundry VTT version 14 or higher
- A Discord bot with proper permissions
- Access to a forum-style channel in Discord

## License

MIT