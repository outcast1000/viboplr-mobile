# Tauri finds the plugin class by name; the manifest names the service.
-keep class com.alex.viboplr.player.PlayerPlugin { *; }
-keep class com.alex.viboplr.player.PlaybackService { *; }
# The Rust core exports its function under this name.
-keep class com.alex.viboplr.player.StoryCore { *; }
# Argument classes are filled in by Jackson through reflection.
-keep class com.alex.viboplr.player.QueueItem { *; }
-keep class com.alex.viboplr.player.SetQueueArgs { *; }
-keep class com.alex.viboplr.player.ControlArgs { *; }
-keep class com.alex.viboplr.player.EventChannelArgs { *; }
