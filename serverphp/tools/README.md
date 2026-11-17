# Shop Finder (web scraper) - server setup

The "🔎 Find Shops" button on **New Lead GEN** and **New Lead Solar** runs
`webscraper.py` through `serverphp/run_webscraper.php`.
The old `webscraper.exe` is no longer needed (and it stopped working after 22 Dec 2026).

## One-time setup on the server (Windows / XAMPP)

1. Install **Python 3.12 or 3.13** from python.org. Tick **"Add python.exe to PATH"**
   and choose **"Install for all users"** (Apache runs as a service and cannot see per-user installs).
2. Install the packages (Command Prompt):
   ```
   python -m pip install requests beautifulsoup4
   ```
3. Find the full path of python:  `where python`
   Copy `shopfinder_config.example.php` to `shopfinder_config.php` and put that path in it.
4. Google key (optional, but gives far more shops): create `google_key.txt` in this
   folder with only the key on one line. Without it the free OpenStreetMap data is used.
5. Test from Command Prompt in this folder:
   ```
   python webscraper.py --web --query "electric shops in Kochi"
   ```
   It should print one line of JSON.

`google_key.txt`, `shopfinder_config.php`, `results/` and the logs are in `.gitignore`
and are blocked from the browser by `.htaccess`.

If a search fails, the last run's messages are in `webscraper_last_run.log`.

## Console use (as before)

`python webscraper.py` still works as the interactive program (no expiry).

## Linux hosting (cPanel / VPS)

`run_webscraper.php` finds Python by itself (`python3`, `python`, `/usr/bin/python3`,
`/opt/alt/python3*/bin/python3` ...). You only need:

1. **Do not upload** the Windows `shopfinder_config.php` (it points to `C:\Users\...`).
   Delete it on the server, or set the Linux path in it, e.g.
   `<?php return ['python' => '/usr/bin/python3'];`  (find it with `which python3`).
2. Packages: nothing to install - they are bundled in `serverphp/tools/pylib`
   (upload that folder). Optionally you can still install them, from SSH or cPanel → Terminal:
   ```
   python3 -m pip install --user requests beautifulsoup4
   ```
   No Terminal? Ask the hosting provider to install them, or use cPanel →
   "Setup Python App" and install `requests` and `beautifulsoup4` there
   (then put that app's python path in `shopfinder_config.php`).
3. The `serverphp/tools` folder must be writable by PHP (results are saved there):
   ```
   chmod 755 serverphp/tools
   ```
4. PHP's `proc_open` must be allowed. Some cheap shared hosting disables it -
   Shop Finder then says so; ask the provider to enable it or use a VPS.

## Checking that it works (Terminal / SSH)

```
cd ~/app.everestagencies/serverphp/tools
python3 webscraper.py --check
```
Shows the Python and SSL versions, whether the packages load, whether a Google key is
found, and which internet services the server can reach.

Searches run in the background (folder `jobs/`), so hosting time limits (503) do not
stop them; the page checks every 3 seconds and shows the progress.

Tip: for an area inside a city, add the city: `electric shops in Kaloor, Kochi`
(otherwise "Kaloor" may match another Kaloor, e.g. in Idukki).
