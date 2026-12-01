export class VersionConflict extends Error {
  constructor(message = 'Draft changed while saving') { super(message); this.name = 'VersionConflict'; this.code = 'VERSION_CONFLICT'; }
}
