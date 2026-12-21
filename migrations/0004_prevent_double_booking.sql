CREATE TRIGGER prevent_appointment_overlap
BEFORE INSERT ON appointments
WHEN NEW.status IN ('pending', 'confirmed')
BEGIN
    SELECT RAISE(ABORT, 'appointment_time_conflict')
    WHERE EXISTS (
        SELECT 1
        FROM appointments
        WHERE master_id = NEW.master_id
          AND status IN ('pending', 'confirmed')
          AND start_at < NEW.end_at
          AND end_at > NEW.start_at
    );
END;

CREATE TRIGGER prevent_appointment_update_overlap
BEFORE UPDATE OF master_id, start_at, end_at, status ON appointments
WHEN NEW.status IN ('pending', 'confirmed')
BEGIN
    SELECT RAISE(ABORT, 'appointment_time_conflict')
    WHERE EXISTS (
        SELECT 1
        FROM appointments
        WHERE master_id = NEW.master_id
          AND id != NEW.id
          AND status IN ('pending', 'confirmed')
          AND start_at < NEW.end_at
          AND end_at > NEW.start_at
    );
END;