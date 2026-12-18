extends Control
## Minimal Godot 4.8 smoke scene verifying `addons/sceneshard/` compiles and exports cleanly to Web.

var client: ShardClient
var synchronizer: ShardSynchronizer
var checkpoint: ShardCheckpoint
var replay_player: ShardReplayPlayer

@onready var status_label: Label = $StatusLabel


func _ready() -> void:
	client = ShardClient.new()
	client.name = "ShardClient"
	add_child(client)

	synchronizer = ShardSynchronizer.new()
	synchronizer.name = "ShardSynchronizer"
	add_child(synchronizer)

	checkpoint = ShardCheckpoint.new()
	checkpoint.name = "ShardCheckpoint"
	add_child(checkpoint)

	replay_player = ShardReplayPlayer.new()
	replay_player.name = "ShardReplayPlayer"
	replay_player.synchronizer = synchronizer
	add_child(replay_player)

	status_label.text = "SceneShard %s (wire %s)" % [
		ShardProtocol.PACKAGE_VERSION,
		ShardProtocol.WIRE_VERSION,
	]
