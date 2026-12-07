const READ_METHODS = new Set(['rpa.type.get','rpa.type.list','rpa.stage.get','rpa.stage.listForType','rpa.item.get','rpa.item.list','rpa.item.getTasks','rpa.fields.getSettings','rpa.timeline.listForItem']);
const TYPE_ARGUMENTS = {
  'rpa.type.update': p => p.id,
  'rpa.type.delete': p => p.id,
  'rpa.stage.add': p => p.fields?.typeId,
  'rpa.item.add': p => p.typeId,
  'rpa.item.update': p => p.typeId,
  'rpa.item.delete': p => p.typeId,
  'rpa.fields.setSettings': p => p.typeId,
  'rpa.fields.setVisibilitySettings': p => p.typeId
};

export function assertRpaWriteAllowed(method, params, newTypeIds = []) {
  if (!method.startsWith('rpa.') || READ_METHODS.has(method)) return;
  const typeId = TYPE_ARGUMENTS[method]?.(params);
  // IDs may only come from the dedicated provisioning registry, never from
  // discovered existing processes or a client/model instruction.
  if (!typeId || !newTypeIds.map(String).includes(String(typeId))) {
    throw Object.assign(new Error('EXISTING_RPA_WRITE_FORBIDDEN'), { code: 'EXISTING_RPA_WRITE_FORBIDDEN', knownFailure: true });
  }
}
