// Loads .env from the project folder, without dotenv's start-up banner.
import dotenv from 'dotenv';

dotenv.config({ quiet: true });
