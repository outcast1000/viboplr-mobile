# Tauri finds the plugin class by name; the manifest names the service.
-keep class com.alex.viboplr.player.PlayerPlugin { *; }
-keep class com.alex.viboplr.player.PlaybackService { *; }
# The Rust core exports its functions under these names.
-keep class com.alex.viboplr.player.StoryCore { *; }
-keep class com.alex.viboplr.player.StreamTitleCore { *; }
-keep class com.alex.viboplr.player.TitleVerdictCore { *; }
# Argument classes are filled in by Jackson through reflection.
-keep class com.alex.viboplr.player.QueueItem { *; }
-keep class com.alex.viboplr.player.SetQueueArgs { *; }
-keep class com.alex.viboplr.player.ControlArgs { *; }
-keep class com.alex.viboplr.player.EventChannelArgs { *; }
