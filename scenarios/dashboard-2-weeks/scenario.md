---
title: Dashboard in 2 weeks
working_days: 10
start_date: 1
start: d1 12:00
starting_budget: 25000
daily_points: 8
meeting_cost: 3
talk_cost: 2
---

## Brief

You are a consultant running a small project for Nordis (an industrial parts distributor, about 400 people). Today the board gets its numbers from several Excel files stitched together by hand. The project sponsor, Anna (Sales Director), wants a simple dashboard for the board meeting on the 15th. Marek, the financial controller and business owner, knows the data and what it means.

The project has five steps: an inventory of the Excel files, finding and defining the KPIs, a data model, moving the data into a simple database, and the dashboard. Your team is Bartek (tech lead), Ewa (data engineer) and Kuba (BI developer). You assign them tasks; they estimate and deliver them.

Money: you start with a budget of 25,000 PLN, and the team costs 4,600 PLN for every day it is on the project. The client pays for accepted milestones: the KPI list (Marek), the data in the database (Marek) and the dashboard (Anna). If the money runs out, or Anna has not accepted the dashboard by the board meeting, you lose. You win if the dashboard is accepted and the project makes a profit.

Time: 10 working days, from Monday the 1st to Friday the 12th. The board meets on Monday the 15th at 9:00, and that is when the session ends. People have calendars, including random errands and meetings among themselves. Meetings with you use activity points (a meeting 3 pts, a face-to-face talk 2 pts, an acceptance request 2 pts). You have 8 pts a day, and when they run out, your day is over. Chat costs only time.

You start on Monday at 12:00, at the kick-off with Anna and Marek.

## Goal

Get Anna to accept the dashboard before the board meeting, with a profit for the project. Along the way, work out with Marek which KPIs are really needed and how to calculate them, make decisions when the team hits problems, and don't burn out the team.

## Shared context

- Nordis: industrial parts distribution, 400 people, three regions (North, Central, South).
- Today the board report is built in Excel. Marek puts it together from several files from sales and a CRM export.
- The project starts on Monday the 1st. The board meeting is on Monday the 15th at 9:00.
- The consultant's team: Bartek (tech lead), Ewa (data engineer), Kuba (BI developer).
- The data should end up in a simple database (PostgreSQL), and the dashboard should be one page with a few KPIs.

## Client data

The truth about the files. Marek knows all of it; the team learns it only after the inventory.

- Sales_final.xlsx, Sales_final_v2.xlsx and Sales_final_MAREK.xlsx: three versions of the same sales summary (invoices, region, customer, net amount, cost). Only Marek's version is correct, because the others are missing the December credit notes.
- Monthly_report.xlsx (Marek): an "Adjustments" sheet with manual revenue adjustments, about 3–4% a month. Without it the totals don't match the board report.
- Customers.xlsx: a CRM export with about 8% duplicate customers (names spelled differently, same tax IDs).
- Plan_2026.xlsx: the sales plan per region and month.
- Receivables.xlsx: payment terms and dates payments came in. Nobody except Marek mentions it.

## Tasks

- excel | Excel inventory | 8h | ewa | | A list of files, sheets, columns and data quality problems.
- kpi | KPI discovery and definitions | 8h | bartek | excel | A list of KPIs with a definition, data source and calculation for each.
- model | Data model | 8h | ewa | kpi | Tables, keys and relations in the database for the agreed KPIs.
- etl | Loading data into the database | 12h | ewa | model | Loading the Excel files into PostgreSQL with cleaning and adjustments.
- dash | Dashboard | 12h | kuba | kpi, etl | A one-page dashboard with the KPIs for the board.

## Milestones

- kpi-ok | KPI list accepted | 12000 | marek | kpi
- data-ok | Data in the database | 15000 | marek | model, etl
- dash-ok | Dashboard accepted | 30000 | anna | dash

## Problems

- versions | excel | 0.8 | There are three versions of the "Sales_final" summary and their totals differ. Nobody knows which one is correct.
  - Find out from Marek which one is correct | talk marek
  - Take the newest version | quality -1
  - Merge all three and remove duplicates | time +6h
- scope | kpi | 0.6 | Through Bartek, Anna adds a "live CRM pipeline" to the scope.
  - Add it to the scope | time +8h, trust anna +1, trust marek -1
  - Say no, there isn't enough time | trust anna -1
  - Move it to phase 2 and discuss it with Anna | talk anna
- adjustments | etl | 0.7 | Total revenue in the database differs from Marek's report by 3.5%.
  - Ask Marek about the difference | talk marek
  - Leave it, it's a small difference | quality -2
  - Add a lump-sum adjustment so it matches | time +2h, quality -1
- duplicates | etl | 0.5 | About 8% of the customer export are duplicates.
  - Deduplicate by tax ID | time +4h
  - Skip it, it's only the customer count | quality -1
- sick-day | dash | 0.35 | Kuba is sick and out for a day.
  - Wait until Kuba is back | time +8h
  - Hire a freelancer for a day | cost 2500
  - Bartek takes over part of the work | time +3h, trust bartek -1

## Backstage meetings

- anna, marek | Budget and the board | 0.35
- bartek, ewa, kuba | Team sync | 0.5

## Starting meetings

- kickoff | Client kick-off | anna, marek | d1 12:00

## Opening messages

- kickoff | anna | Hello, thanks for coming. In short: I have the board on the 15th and I want to show them a simple dashboard instead of our Excel files. Marek knows where the numbers come from. How do we do this?
- team | bartek | Hey. Before you promise anything: we haven't seen a single Excel file yet. Have Ewa do the inventory, then we'll know where we stand.
- team | kuba | I'm ready as soon as there's data! 💪
