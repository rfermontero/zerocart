ALTER TABLE orders ADD COLUMN public_token TEXT;
CREATE UNIQUE INDEX orders_public_token ON orders (public_token);
