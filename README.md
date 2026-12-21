#  Barbershop Telegram Bot

A Telegram-based appointment booking system for barbershops, built with **TypeScript**, **Cloudflare Workers**, and **Cloudflare D1**.

The project aims to simplify appointment management, reduce manual work, and provide clients with a convenient way to book services directly through Telegram.

## ✨ Project Overview

Barbershop Telegram Bot is designed to automate the appointment booking process and help barbers manage their schedules.

### Key Features

- 📅 Appointment booking through Telegram
- 💈 Service and barber selection
- 🕒 Date and available time-slot selection
- 🔄 Appointment management
- 🔔 Automated appointment reminders
- 🗄️ Persistent data storage with Cloudflare D1
- ☁️ Serverless deployment architecture

## 🛠️ Tech Stack

| Technology | Purpose |
|---|---|
| TypeScript | Application logic |
| Cloudflare Workers | Serverless runtime |
| Cloudflare D1 | SQL database |
| Wrangler | Development and deployment |
| Vitest | Testing framework |

## 🏗️ Project Structure

```text
.
├── migrations/          # Database migrations
├── src/                 # Application source code
├── test/                # Tests
├── package.json         # Dependencies and scripts
├── tsconfig.json        # TypeScript configuration
├── vitest.config.mts    # Vitest configuration
└── wrangler.jsonc       # Cloudflare Workers configuration
```

## 🏗️ Architecture

The bot uses a serverless architecture built around Cloudflare Workers.

```text
Telegram Client
      |
      | HTTPS Webhook
      v
Cloudflare Worker
(TypeScript + grammY)
      |
      +--------------------+
      |                    |
      v                    v
Cloudflare D1         Cron Triggers
(Database)            (Scheduled Jobs)
      |                    |
      +--------------------+
               |
               v
        Telegram Bot API
```

### Core Components

- **Telegram Bot API** — receives user interactions and sends messages.
- **Cloudflare Workers** — executes bot logic in a serverless environment.
- **grammY** — handles Telegram updates, commands and callback queries.
- **Cloudflare D1** — stores users, barbers, services, schedules and appointments.
- **Cron Triggers** — periodically executes scheduled background tasks.
- **Wrangler** — manages local development and deployment.

## ⚙️ Booking Workflow

The customer booking process follows these steps:

1. Select a service.
2. Select a barber.
3. Choose an available date.
4. Select an available time slot.
5. Share a phone number to complete the booking.
6. Receive booking confirmation.

## 🔐 Reliability and Security

The project documentation covers several important reliability considerations:

- Webhook secret validation.
- Protection against unauthorized incoming requests.
- Prevention of overlapping appointments.
- Persistent appointment storage.
- Reminder job statuses and recovery considerations.
- Timezone-aware appointment scheduling.

## 🕒 Scheduled Tasks

The planned background processing uses Cloudflare Cron Triggers.

The reminder scheduler is configured to run periodically and process pending reminder jobs.

Reminder delivery uses database statuses to reduce duplicate processing. Exactly-once delivery cannot be guaranteed across the database and Telegram API.

## 🗄️ Database Migration

The project evolved from a Python and PostgreSQL implementation toward a TypeScript and Cloudflare D1 architecture.

The migration process covers:

- Users and Telegram identifiers.
- Barbers and roles.
- Services and prices.
- Barber-service relationships.
- Working schedules and exceptions.
- Existing appointments and their statuses.

## 🚀 Getting Started

### Prerequisites

- Node.js
- npm
- A Cloudflare account (for deployment)

### Installation

Clone the repository:

```bash
git clone https://github.com/woozo482ctrl/Barbershop-Telegram-Bot.git
cd Barbershop-Telegram-Bot
```

Install dependencies:

```bash
npm install
```

### Local Development

Start the local development environment:

```bash
npx wrangler dev
```

## 🗃️ Database

The project uses Cloudflare D1, a serverless SQL database.

Database schema changes are managed through SQL migrations stored in the `migrations/` directory.

## ☁️ Deployment

The application is designed to run on Cloudflare Workers.

Deployment is managed using Wrangler.

## 🎯 Project Goals

- Simplify the booking experience for customers.
- Reduce manual appointment management.
- Make the system easier to maintain and extend.
- Use a serverless architecture for deployment.

## 📌 Project Status

This repository is a portfolio project demonstrating the development of a Telegram booking system using TypeScript and Cloudflare technologies.

---

**Built with TypeScript and Cloudflare Workers.**

📸 Screenshots

1. Service and Barber Selection



2. Date Selection



3. Available Time Slots



4. Booking Confirmation
