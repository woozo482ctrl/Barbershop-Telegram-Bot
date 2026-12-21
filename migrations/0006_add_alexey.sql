INSERT INTO masters (id, name, is_active) VALUES (2, 'Алексей', 1);

INSERT INTO master_services (master_id, service_id)
SELECT 2, id FROM services;

INSERT INTO work_schedules (master_id, weekday, start_time, end_time) VALUES
  (2, 2, '11:00', '21:00'),
  (2, 3, '11:00', '21:00'),
  (2, 4, '11:00', '21:00'),
  (2, 5, '11:00', '21:00'),
  (2, 6, '11:00', '21:00');
