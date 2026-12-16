-- When the newest block read was made: a node that stops following the chain keeps answering, with old blocks.
ALTER TABLE reader_status ADD COLUMN block_time_ms INTEGER;
