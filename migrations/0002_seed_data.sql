
PRAGMA foreign_keys = ON;

INSERT INTO masters (id, name, is_active)
VALUES (1, 'Юрий', 1);

INSERT INTO services (id, name, price, duration_minutes, is_active)
VALUES
(1, 'Мужская стрижка', 1500, 60, 1),
(2, 'Детская стрижка', 1100, 60, 1),
(3, 'Моделирование бороды', 1000, 30, 1),
(4, 'Коррекция бороды', 700, 30, 1),
(5, 'Тонирование бороды', 700, 60, 1),
(6, 'Удаление волос воском', NULL, 20, 1),
(7, 'Маска', NULL, 20, 1);

INSERT INTO master_services (master_id, service_id)
VALUES
(1, 1),
(1, 2),
(1, 3),
(1, 4),
(1, 5),
(1, 6),
(1, 7);

INSERT INTO work_schedules (master_id, weekday, start_time, end_time)
VALUES
(1, 1, '11:00', '21:00'),
(1, 4, '11:00', '21:00'),
(1, 5, '11:00', '21:00'),
(1, 6, '11:00', '21:00'),
(1, 0, '11:00', '21:00');
