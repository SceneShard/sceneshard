extends SceneTree
## Headless Godot 4.8 verification suite for `addons/sceneshard/` client addon classes.
## Run via: `godot --headless --path packages/godot-addon --script res://tests/verify_addon.gd`

var _failures: PackedStringArray = PackedStringArray()


class MockPawn extends RefCounted:
	var hp: int = 100
	var label: String = "alpha"


var _ran: bool = false


func _process(_delta: float) -> bool:
	if _ran:
		return true
	_ran = true
	_test_protocol_and_roles()
	_test_context_and_virtual_clock()
	_test_client_wire_roundtrip()
	_test_synchronizer_and_checkpoint()
	_test_readonly_signal_observer()
	_test_replay_player_and_test_harness()
	_test_smoke_scene_instantiation()

	if not _failures.is_empty():
		for msg in _failures:
			printerr("[FAIL] %s" % msg)
		printerr("SceneShard addon verification failed (%d failures)." % _failures.size())
		quit(1)
		return true

	print("SceneShard addon verification passed (wire %s)." % ShardProtocol.WIRE_VERSION)
	quit(0)
	return true


func _assert(condition: bool, message: String) -> void:
	if not condition:
		_failures.append(message)


func _test_protocol_and_roles() -> void:
	_assert(ShardProtocol.WIRE_VERSION == "0.1.0-pre.1", "Expected WIRE_VERSION 0.1.0-pre.1")
	_assert(ShardProtocol.has_minimum_role("developer", "qa"), "developer >= qa")
	_assert(ShardProtocol.has_minimum_role("qa", "playtester"), "qa >= playtester")
	_assert(not ShardProtocol.has_minimum_role("player", "qa"), "player < qa")
	_assert(ShardProtocol.to_non_negative_int(42.0) == 42, "float integer coercion works")
	_assert(ShardProtocol.to_non_negative_int(-1.0) == -1, "negative float rejected")


func _test_context_and_virtual_clock() -> void:
	var closure: Dictionary = {
		"schemaVersion": 1,
		"buildSha": "a1b2c3d4",
		"rulesVersion": "1.0.0",
		"seed": "0x42cafe",
		"epochMs": 1797552000000,
		"flags": {
			"rules.sudden_death_turn": {"value": 20, "variant": "baseline"},
		},
		"claims": ["season_pass"],
		"matchConfig": {"mode": "ranked"},
		"participants": [
			{"seat": 0, "claims": ["founder_pack"]},
		],
	}
	var ctx: ShardContext = ShardContext.from_dict(closure)
	_assert(ctx.get_build_sha() == "a1b2c3d4", "context buildSha")
	_assert(ctx.get_seed() == "0x42cafe", "context seed")
	_assert(int(ctx.get_flag("rules.sudden_death_turn", 0)) == 20, "context flag read")
	_assert(ctx.get_flag_variant("rules.sudden_death_turn") == "baseline", "context flag variant")
	_assert(ctx.has_claim("season_pass"), "session claim")
	_assert(ctx.has_claim("founder_pack", 0), "seat 0 claim")
	_assert(not ctx.has_claim("founder_pack", 1), "seat 1 lacks founder_pack")

	var start_now: int = ctx.now()
	_assert(start_now == 1797552000000, "virtual clock starts at epochMs")
	_assert(ctx.advance_clock_ms(250) == 1797552000250, "virtual clock advances deterministically")

	ctx.apply_env_patch({"rules.sudden_death_turn": 12})
	_assert(int(ctx.get_flag("rules.sudden_death_turn", 0)) == 12, "apply_env_patch updates flag")


func _test_client_wire_roundtrip() -> void:
	var client: ShardClient = ShardClient.new()
	var hello_raw: String = client.queue_hello("a1b2c3d4", 0)
	var action_raw: String = client.queue_action("place_mark", {"cell": 4}, 1)
	var drained: PackedStringArray = client.drain_outbound_frames()
	_assert(drained.size() == 2, "client queued 2 outbound frames")
	_assert(drained[0] == hello_raw and drained[1] == action_raw, "drained frames match queued JSON")

	var welcome_json: String = ShardProtocol.encode_wire_envelope(
		"room.welcome",
		1,
		{
			"roomId": "room_01",
			"seat": 0,
			"role": "developer",
			"buildSha": "a1b2c3d4",
			"latestSeq": 1,
			"envClosure": {
				"schemaVersion": 1,
				"buildSha": "a1b2c3d4",
				"epochMs": 1797552000000,
				"flags": {"speed": {"value": 2}},
				"participants": [{"seat": 0}],
			},
		},
		"room_01"
	)
	_assert(client.ingest_raw_frame(welcome_json), "client ingests room.welcome")
	_assert(client.room_id == "room_01" and client.assigned_seat == 0, "client state updated from welcome")
	_assert(int(client.context.get_flag("speed", 0)) == 2, "client hydrates ShardContext")

	var patch_json: String = ShardProtocol.encode_wire_envelope(
		"room.env_patch",
		2,
		{
			"tick": 3,
			"patch": {"speed": 5},
		},
		"room_01"
	)
	_assert(client.ingest_raw_frame(patch_json), "client ingests room.env_patch")
	_assert(int(client.context.get_flag("speed", 0)) == 5, "client applies room.env_patch")
	client.free()


func _test_synchronizer_and_checkpoint() -> void:
	var pawn: MockPawn = MockPawn.new()
	var sync_node: ShardSynchronizer = ShardSynchronizer.new()
	sync_node.register_property("pawn_1", pawn, &"hp")
	sync_node.register_property("pawn_1", pawn, &"label")

	var world_0: Dictionary = sync_node.capture_replicated_world()
	_assert(int((world_0["pawn_1"] as Dictionary)["hp"]) == 100, "synchronizer captures initial hp")

	pawn.hp = 65
	var delta_1: Dictionary = sync_node.capture_pframe_delta(world_0)
	_assert(delta_1.has("pawn_1"), "synchronizer detects dirty entity")

	pawn.hp = 10
	sync_node.apply_replicated_world(world_0)
	_assert(pawn.hp == 100, "synchronizer restores I-frame world state")
	sync_node.apply_pframe_delta({"pawn_1": {"hp": 65}})
	_assert(pawn.hp == 65 and pawn.label == "alpha", "synchronizer merges P-frame delta")
	sync_node.free()

	var cp: ShardCheckpoint = ShardCheckpoint.new()
	cp.schema_version = 2
	var restored_hp: Dictionary = {"hp": 0}
	cp.save_callable = func() -> Dictionary:
		return {"hp": 77}
	cp.migrate_callable = func(from_ver: int, old_state: Dictionary) -> Dictionary:
		if from_ver == 1:
			return {"hp": int(old_state.get("legacy_hp", 0))}
		return old_state
	cp.load_callable = func(new_state: Dictionary) -> bool:
		restored_hp["hp"] = int(new_state.get("hp", 0))
		return true

	var saved: Dictionary = cp.save_checkpoint(5)
	_assert(int(saved["schemaVersion"]) == 2 and int((saved["state"] as Dictionary)["hp"]) == 77, "checkpoint saves v2")
	_assert(cp.load_checkpoint({"schemaVersion": 1, "tick": 2, "state": {"legacy_hp": 44}}), "checkpoint migrates v1 -> v2")
	_assert(int(restored_hp["hp"]) == 44, "migrated checkpoint loaded")
	cp.free()


func _test_readonly_signal_observer() -> void:
	var sig: ShardSignal = ShardSignal.new(4)
	var caller_payload: Dictionary = {"gold": 50}
	sig.observe("ChestOpened", caller_payload, 1)
	caller_payload["gold"] = 9999

	var obs: Array[Dictionary] = sig.find_observations("ChestOpened")
	_assert(obs.size() == 1, "ShardSignal recorded observation")
	_assert(int((obs[0]["data"] as Dictionary)["gold"]) == 50, "ShardSignal deep-copies caller payload immutably")


func _test_replay_player_and_test_harness() -> void:
	var fixture_text: String = FileAccess.get_file_as_string("res://fixtures/sample_match.repro.jsonl")
	_assert(not fixture_text.is_empty(), "Loaded res://fixtures/sample_match.repro.jsonl")

	var player: ShardReplayPlayer = ShardReplayPlayer.new()
	_assert(player.load_ndjson(fixture_text), "ShardReplayPlayer parses golden .repro.jsonl")
	var at_tick_1: Dictionary = player.seek_to_tick(1)
	_assert(int(at_tick_1.get("activeSeat", -1)) == 1, "seek_to_tick(1) folds P-frame 1")
	var at_tick_2: Dictionary = player.seek_to_tick(2)
	_assert(int(at_tick_2.get("activeSeat", -1)) == 0, "seek_to_tick(2) folds P-frame 2")
	_assert(int(player.context.get_flag("rules.sudden_death_turn", 0)) == 15, "seek_to_tick(2) applies env_patch")
	player.free()

	var harness: ShardTestHarness = ShardTestHarness.new()
	var report: Dictionary = harness.run_ndjson(fixture_text)
	_assert(bool(report.get("passed", false)), "ShardTestHarness passed golden .repro.jsonl: %s" % JSON.stringify(report.get("failures", [])))
	_assert(int(report.get("assertions_run", 0)) == 6, "ShardTestHarness ran all 6 assertions")


func _test_smoke_scene_instantiation() -> void:
	var packed: PackedScene = load("res://scenes/smoke_main.tscn") as PackedScene
	_assert(packed != null, "Loaded res://scenes/smoke_main.tscn")
	if packed != null:
		var inst: Node = packed.instantiate()
		root.add_child(inst)
		_assert(inst.get_node_or_null("ShardClient") != null, "SmokeMain instantiated ShardClient child")
		_assert(inst.get_node_or_null("ShardSynchronizer") != null, "SmokeMain instantiated ShardSynchronizer child")
		inst.free()
