# Foundry VTT Discord Sync - Setup Guide

This document explains how to set up and configure the Discord Sync module for Foundry VTT.

## Prerequisites

1. **Discord Bot Token**
   - Go to [Discord Developer Portal](https://discord.com/developers/applications)
   - Create a new application or use an existing one
   - Navigate to "Bot" section and create a bot (or use existing bot)
   - Copy the bot token from the "Token" field

2. **Permissions**
   - Your Discord bot needs permissions to read messages in your forum channel
   - The bot must be in the server where you want to sync posts

3. **Forum Channel ID**
   - Enable Developer Mode in Discord settings (User Settings > Advanced)
   - Right-click on your forum channel and select "Copy ID"
   - This will give you the channel ID needed for configuration

4. **Guild/Server ID**
   - With Developer Mode enabled, right-click on your server name
   - Select "Copy ID" to get your guild ID

## Installation

1. Download or clone this repository
2. Place it in your Foundry VTT `systems` folder (or modules folder depending on version)
3. Enable the module from Foundry's module settings

## Configuration

After enabling the module, you'll find its configuration options under:

**Settings > Configure Settings > Foundry VTT Discord Sync**

### Required Settings:
1. **Discord Bot Token**: Paste your bot token here
2. **Guild ID**: The Discord server ID where your forum channel is located  
3. **Forum Channel ID**: The ID of the forum channel you want to sync

### Optional Settings:
1. **Sync Frequency (minutes)**: How often to automatically check for new posts (default 5 minutes)
2. **Auto Sync Enabled**: Toggle automatic synchronization on/off
3. **Sync Now**: Manual trigger button to force an immediate sync

## Usage

Once configured, the module will:

- Create a journal entry in Foundry VTT for each post found in your Discord forum channel
- Add comments as pages within those journal entries
- Automatically sync at your specified interval if auto-sync is enabled
- Allow you to manually trigger synchronization with the "Sync Now" button

## Troubleshooting

### Common Issues:
1. **Invalid Token**: Ensure that your bot token is correct and hasn't been revoked
2. **Permissions**: Verify that your bot has permissions to read messages in the forum channel
3. **Channel IDs**: Make sure you've copied the correct Guild ID and Forum Channel ID with Developer Mode enabled

### Error Messages:
- "Please configure your Discord bot token in settings": You haven't entered a token yet
- "Failed to fetch Discord posts: ...": Could be network issues or permissions problems
- "Failed to sync post '...': ...": Individual post failed, but other posts should still work

## Advanced Usage

For developers and advanced users:
1. The module uses Foundry VTT's journal system for storage
2. All entries are flagged with `discordSync` metadata to track their origin
3. You can modify the JavaScript code in `scripts/initialize.js` to customize behavior
4. The module is designed to be extendable and configurable

## Support

If you encounter issues or have questions about using this module, please:
1. Check your browser's console for error messages 
2. Review Foundry VTT logs for additional details
3. Ensure all IDs are correct and permissions are set properly in Discord