class_name ShardSynchronizer
extends Node
## Keyframe (`iframe`) and delta (`pframe`) entity property synchronizer (`addons/sceneshard/`).
## Binds replicated entity properties or dictionary state bags for snapshot capture and projection.

var _bindings: Dictionary = {}
var _world_state: Dictionary = {}


func register_property(entity_id: String, target: Object, property_name: StringName) -> void:
	if entity_id.is_empty() or target == null:
		return
	if not _bindings.has(entity_id):
		_bindings[entity_id] = []
	var prop_list: Array = _bindings[entity_id]
	prop_list.append({
		"target": target,
		"property": property_name,
	})


func capture_replicated_world() -> Dictionary:
	var snapshot: Dictionary = _world_state.duplicate(true)
	for entity_key in _bindings.keys():
		var entity_id: String = String(entity_key)
		var entity_bag: Dictionary = {}
		if snapshot.has(entity_id) and typeof(snapshot[entity_id]) == TYPE_DICTIONARY:
			entity_bag = (snapshot[entity_id] as Dictionary).duplicate(true)
		var prop_list: Array = _bindings[entity_key]
		for binding_entry in prop_list:
			var binding: Dictionary = binding_entry
			var target: Variant = binding.get("target")
			var prop_name: StringName = binding.get("property", &"")
			if is_instance_valid(target) and not String(prop_name).is_empty():
				entity_bag[String(prop_name)] = (target as Object).get(prop_name)
		snapshot[entity_id] = entity_bag
	_world_state = snapshot.duplicate(true)
	return snapshot


func capture_pframe_delta(previous_world: Dictionary) -> Dictionary:
	var current: Dictionary = capture_replicated_world()
	var delta: Dictionary = {}
	for key in current.keys():
		if not previous_world.has(key) or not ShardProtocol.values_equal(previous_world[key], current[key]):
			var val: Variant = current[key]
			if typeof(val) == TYPE_DICTIONARY:
				delta[key] = (val as Dictionary).duplicate(true)
			elif typeof(val) == TYPE_ARRAY:
				delta[key] = (val as Array).duplicate(true)
			else:
				delta[key] = val
	return delta


func apply_replicated_world(world: Dictionary) -> void:
	_world_state = world.duplicate(true)
	_push_to_bound_objects(_world_state)


func apply_pframe_delta(delta: Dictionary) -> void:
	for key in delta.keys():
		var incoming: Variant = delta[key]
		if (
			typeof(incoming) == TYPE_DICTIONARY
			and _world_state.has(key)
			and typeof(_world_state[key]) == TYPE_DICTIONARY
		):
			var merged: Dictionary = (_world_state[key] as Dictionary).duplicate(true)
			var incoming_dict: Dictionary = incoming
			for sub_key in incoming_dict.keys():
				merged[sub_key] = incoming_dict[sub_key]
			_world_state[key] = merged
		elif typeof(incoming) == TYPE_DICTIONARY:
			_world_state[key] = (incoming as Dictionary).duplicate(true)
		elif typeof(incoming) == TYPE_ARRAY:
			_world_state[key] = (incoming as Array).duplicate(true)
		else:
			_world_state[key] = incoming
	_push_to_bound_objects(delta)


func get_world_state() -> Dictionary:
	return _world_state.duplicate(true)


func _push_to_bound_objects(source: Dictionary) -> void:
	for entity_key in _bindings.keys():
		var entity_id: String = String(entity_key)
		if not source.has(entity_id) or typeof(source[entity_id]) != TYPE_DICTIONARY:
			continue
		var entity_state: Dictionary = source[entity_id]
		var prop_list: Array = _bindings[entity_key]
		for binding_entry in prop_list:
			var binding: Dictionary = binding_entry
			var target: Variant = binding.get("target")
			var prop_name: StringName = binding.get("property", &"")
			var prop_key: String = String(prop_name)
			if is_instance_valid(target) and entity_state.has(prop_key):
				(target as Object).set(prop_name, entity_state[prop_key])
