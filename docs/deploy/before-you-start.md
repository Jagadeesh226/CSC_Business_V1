# Before you start: what to buy and collect

For the project owner. When everything here is ticked, setting up the server
takes one sitting with the [server guide](README.md). Use the **client's name
and email** for every account, so T S Computers owns them.

Prices change: look at the price **and the renewal price** before paying.

## 1. Buy or sign up

- [ ] **Server**: Hostinger **KVM 2** (8 GB memory, 100 GB disk).
  - Location: **India**.
  - Operating system: plain **Ubuntu 24.04**, without a control panel.
  - Add an SSH key when it asks (see 2). Keep the root password in a password
    manager as well.
  - Note the **IP address** it shows.
  - Note the last day of the **refund period**.
- [ ] **Domain**: `tscomputers.in` (or another free name).
  - In its DNS settings add one record: type **A**, name **crm**, value = the
    server's IP address.
  - If there is a record of type **AAAA** for `crm`, delete it.
- [ ] **Backup storage**: an Amazon AWS account, with a bucket in **Hyderabad**
      and a user `crm-backup` ([backups.md](backups.md), section 2, step by step).
- [ ] **Alert emails**: a free account at healthchecks.io (a backup failed) and
      at UptimeRobot (the site is down).

## 2. The key for signing in to the server

On the Mac that will be used for the setup, in Terminal:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/csc_crm_server
```

Choose a passphrase. Then show the **public** half and paste it where Hostinger
asks for an SSH key:

```bash
cat ~/.ssh/csc_crm_server.pub
```

Never send the other file (`csc_crm_server`, without `.pub`) to anyone.

## 3. Keep on paper and in a password manager

If the server is lost, these bring everything back. If **these** are lost,
nobody can open the saved documents or the backups.

- [ ] `DOCUMENT_ENCRYPTION_KEY` (made in step 3 of the server guide)
- [ ] `RESTIC_PASSWORD`, the backup password (made when the backups are set up)
- [ ] The two keys of the `crm-backup` user
- [ ] The sign-ins of Hostinger, the domain, Amazon and GitHub

## 4. Collect from the client

- [ ] The centre's name, as customers should see it in WhatsApp messages
- [ ] The admin's name and email
- [ ] Each employee's name and email
- [ ] The fee of each service, or "varies"
- [ ] A check of the documents asked for each service
      ([the list](../catalogue/required-documents.md))
- [ ] Each employee's salary, the daily and monthly targets, and the additional
      incentive for a job in each department

## 5. On the day

| Step | Who |
|---|---|
| Prepare the server, make the settings, start the site | Claude, with you signed in to the server |
| Type the admin's password | You |
| Copy the two secrets to paper (3 above) | You |
| Check that the e-Challan and electricity sites open from the server | Claude |
| Load the departments, services, documents and logos (it asks for the admin's password) | You type it, Claude checks the result |
| Turn on the nightly backup and do one test restore | Claude; you paste the storage keys |
| Try a full job with a made-up customer, on a computer and a phone | Both |
| Add the employees, salaries, targets, incentives and fees | You or the client |

The trial data on the Mac does not move over: the live site starts empty.
