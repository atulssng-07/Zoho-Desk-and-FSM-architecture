<?php

use Illuminate\Support\Facades\Schedule;

// Pull changed customers and contacts from ERPNext every 15 minutes.
// Needs the scheduler running (the "scheduler" service in docker-compose.yml).
Schedule::command('erpnext:sync')
    ->everyFifteenMinutes()
    ->withoutOverlapping(30);
