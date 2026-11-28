-- Distributed Ticket Booking System — CockroachDB v23.1 Schema
-- Designed for horizontal scalability, zero hotspots (UUID PKs),
-- atomic single-ticket ownership, and idempotent booking retries.

CREATE DATABASE IF NOT EXISTS ticket_booking;
USE ticket_booking;

CREATE TABLE IF NOT EXISTS users (
    user_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name STRING NOT NULL,
    email STRING UNIQUE NOT NULL,
    password_hash STRING NULL,
    created_at TIMESTAMP DEFAULT now()
);

CREATE TABLE IF NOT EXISTS events (
    event_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title STRING NOT NULL,
    category STRING NOT NULL DEFAULT 'Conference',
    venue STRING NOT NULL DEFAULT 'Main Arena',
    event_date TIMESTAMP NOT NULL,
    total_tickets INT NOT NULL CHECK (total_tickets > 0),
    available_tickets INT NOT NULL CHECK (available_tickets >= 0),
    created_at TIMESTAMP DEFAULT now(),
    CONSTRAINT check_events_inventory_bounds CHECK (available_tickets <= total_tickets)
);

CREATE TABLE IF NOT EXISTS tickets (
    ticket_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id UUID NOT NULL REFERENCES events(event_id) ON DELETE CASCADE,
    seat_label STRING NOT NULL DEFAULT 'GA',
    tier STRING NOT NULL DEFAULT 'Standard',
    price DECIMAL(10, 2) NOT NULL CHECK (price >= 0),
    status STRING NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'pending', 'booked')),
    created_at TIMESTAMP DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tickets_event_status
    ON tickets (event_id, status)
    STORING (seat_label, tier, price);

CREATE TABLE IF NOT EXISTS bookings (
    booking_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(user_id),
    ticket_id UUID NOT NULL REFERENCES tickets(ticket_id),
    idempotency_key STRING UNIQUE NOT NULL,
    booking_status STRING NOT NULL DEFAULT 'completed' CHECK (booking_status IN ('pending', 'completed', 'failed')),
    serving_node INT NULL,
    retries INT NOT NULL DEFAULT 0,
    booking_time TIMESTAMP DEFAULT now()
);

-- Prevents double-booking the same ticket across concurrent SERIALIZABLE transactions.
CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_active_ticket
    ON bookings (ticket_id)
    WHERE booking_status != 'failed';

CREATE INDEX IF NOT EXISTS idx_bookings_user_time
    ON bookings (user_id, booking_time DESC)
    STORING (ticket_id, booking_status, idempotency_key, serving_node, retries);

CREATE INDEX IF NOT EXISTS idx_events_date
    ON events (event_date ASC);
