UPDATE identity_snapshots SET verification_state='FAILED'
  WHERE verification_state NOT IN ('NOT_CONFIGURED','UNVERIFIED','VERIFIED','FAILED');
ALTER TABLE identity_snapshots DROP CONSTRAINT identity_snapshots_state_check;
ALTER TABLE identity_snapshots ADD CONSTRAINT identity_snapshots_state_check CHECK
  (verification_state IN ('NOT_CONFIGURED','UNVERIFIED','VERIFIED','FAILED'));
DROP TABLE ens_evidence;
DROP TABLE ens_operations;
DROP TABLE ens_documents;
