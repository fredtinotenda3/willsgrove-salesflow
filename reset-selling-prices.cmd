@echo off
rem Resets ALL selling prices to the Willsgrove price book, used by every customer.
rem   reset-selling-prices.cmd            dry run - shows what would happen, changes nothing
rem   reset-selling-prices.cmd --confirm  does the reset (old prices are backed up to business-data\prices first)
call npm run db:reset-selling-prices -- %*
