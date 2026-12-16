@echo off
rem Usage: load-willsgrove-prices-more.cmd LISTCODE            (dry run)
rem        load-willsgrove-prices-more.cmd LISTCODE --confirm   (saves)
if "%1"=="" (
  echo Give the price list code.
  exit /b 1
)
call npm run db:load-price-sheets -- --selling "business-data\prices\willsgroove_price_book.xlsx" --list-code %1 --map "business-data\prices\willsgrove-selling-map2.csv" %2
