@echo off
rem Usage: load-willsgrove-prices.cmd LISTCODE            (dry run, saves nothing)
  rem        load-willsgrove-prices.cmd LISTCODE --confirm   (saves)
if "%1"=="" (
  echo Give the price list code, for example: load-willsgrove-prices.cmd TM-OK-BHOLA
  exit /b 1
)
call npm run db:load-price-sheets -- --selling "business-data\prices\willsgroove_price_book.xlsx" --list-code %1 --map "business-data\prices\willsgrove-selling-map.csv" %2
