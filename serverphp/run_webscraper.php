<?php
/*
|--------------------------------------------------------------------------
| Shop Finder (web scraper) - run from the web app
|--------------------------------------------------------------------------
| A search can take a few minutes, but shared hosting stops web requests
| after ~1-2 minutes (503). So the search runs IN THE BACKGROUND:
|
| 1) Start:  POST { "query": "electric shops in Kochi", "fresh": false }
|            -> { "success": true, "status": "running", "job": "<id>" }
|
| 2) Check:  POST { "job": "<id>" }   (the page asks every few seconds)
|            -> { "success": true, "status": "running", "progress": "..." }
|            -> the result: { "success": true, "status": "done", "shops": [...], ... }
|            -> or { "success": false, "message": "..." }
|
|   query : what to find + "in <city/area>", optionally "with phone"
|   fresh : false = continue the same search and return only NEW shops
|           true  = start again from zero
|
| Server setup (one time) - see serverphp/tools/README.md
*/

require_once __DIR__ . '/api_auth.php';

header("Content-Type: application/json; charset=UTF-8");

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    echo json_encode(["success" => false, "message" => "Only POST requests are allowed"]);
    exit;
}

set_time_limit(120);

$toolsDir   = __DIR__ . DIRECTORY_SEPARATOR . 'tools';
$script     = $toolsDir . DIRECTORY_SEPARATOR . 'webscraper.py';
$configFile = $toolsDir . DIRECTORY_SEPARATOR . 'shopfinder_config.php';
$jobsDir    = $toolsDir . DIRECTORY_SEPARATOR . 'jobs';
$stateFile  = $jobsDir . DIRECTORY_SEPARATOR . 'current.json';
$isWindows  = DIRECTORY_SEPARATOR === '\\';

const SF_MAX_JOB_SECONDS = 900;   // a search running longer than this is treated as stuck

function sf_out(array $data)
{
    echo json_encode($data);
    exit;
}

function sf_job_files($jobsDir, $job)
{
    return [
        'out' => $jobsDir . DIRECTORY_SEPARATOR . $job . '.json',
        'log' => $jobsDir . DIRECTORY_SEPARATOR . $job . '.log',
    ];
}

function sf_read_state($stateFile)
{
    $state = @json_decode((string)@file_get_contents($stateFile), true);
    return is_array($state) ? $state : null;
}

/** Is the background process still alive? */
function sf_pid_alive($pid, $isWindows)
{
    $pid = (int)$pid;
    if ($pid <= 0 || $isWindows) {
        return null;                       // unknown -> decided by time only
    }
    if (function_exists('posix_kill')) {
        return @posix_kill($pid, 0);
    }
    return is_dir("/proc/$pid");
}

/** Last meaningful progress line printed by the scraper. */
function sf_progress($logFile)
{
    $log = (string)@file_get_contents($logFile);
    $lines = array_values(array_filter(array_map('trim', preg_split('/\r?\n/', $log))));
    return $lines ? mb_substr(end($lines), 0, 200) : '';
}

function sf_cleanup_old_jobs($jobsDir)
{
    foreach ((array)glob($jobsDir . DIRECTORY_SEPARATOR . '*.{json,log}', GLOB_BRACE) as $f) {
        if (basename($f) !== 'current.json' && @filemtime($f) < time() - 86400) {
            @unlink($f);
        }
    }
}

// ---------------- input ----------------
$input = json_decode(file_get_contents('php://input'), true);
if (!is_array($input)) {
    $input = $_POST;
}

// (another request may create it at the same moment - that is fine)
if (!is_dir($jobsDir) && !@mkdir($jobsDir, 0755, true) && !is_dir($jobsDir)) {
    sf_out([
        "success" => false,
        "message" => "Cannot create the folder serverphp/tools/jobs - make serverphp/tools writable (chmod 755).",
    ]);
}

/*
|--------------------------------------------------------------------------
| 2) CHECK a running search
|--------------------------------------------------------------------------
*/
if (!empty($input['job'])) {
    $job = (string)$input['job'];
    if (!preg_match('/^[a-f0-9]{16}$/', $job)) {
        sf_out(["success" => false, "message" => "Invalid search id."]);
    }

    $files  = sf_job_files($jobsDir, $job);
    $state  = sf_read_state($stateFile);
    $output = trim((string)@file_get_contents($files['out']));
    $result = $output !== '' ? json_decode($output, true) : null;

    $isCurrent = $state && ($state['job'] ?? '') === $job;
    $started   = $isCurrent ? (int)($state['started'] ?? 0) : (int)@filemtime($files['log']);
    $elapsed   = $started ? time() - $started : 0;

    if (is_array($result)) {                       // finished
        if ($isCurrent) {
            @unlink($stateFile);
        }
        @unlink($files['out']);
        @unlink($files['log']);
        $result['status'] = 'done';
        sf_out($result);
    }

    $alive = $isCurrent ? sf_pid_alive($state['pid'] ?? 0, $isWindows) : false;
    $stillRunning = ($alive === true) || ($alive === null && $isCurrent && $elapsed < SF_MAX_JOB_SECONDS);

    if ($stillRunning && $elapsed < SF_MAX_JOB_SECONDS) {
        sf_out([
            "success"  => true,
            "status"   => "running",
            "job"      => $job,
            "elapsed"  => $elapsed,
            "progress" => sf_progress($files['log']),
        ]);
    }

    // Not running any more and no result -> it failed.
    $log = (string)@file_get_contents($files['log']);
    if ($isCurrent) {
        @unlink($stateFile);
    }
    sf_out([
        "success" => false,
        "message" => $elapsed >= SF_MAX_JOB_SECONDS
            ? "The search took too long and was stopped. Try a smaller area, or add a Google key (google_key.txt) - it is much faster."
            : "The search stopped without a result. See Technical details.",
        "details" => mb_substr($log, -1500),
    ]);
}

/*
|--------------------------------------------------------------------------
| 1) START a search
|--------------------------------------------------------------------------
*/
$query = trim((string)($input['query'] ?? ''));
$query = preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $query);   // no control characters / new lines
$fresh = !empty($input['fresh']) && $input['fresh'] !== 'false';

if ($query === '' || mb_strlen($query) > 150) {
    sf_out(["success" => false, "message" => "Type what to find and where, e.g. 'electric shops in Kochi'."]);
}

if (!file_exists($script)) {
    sf_out(["success" => false, "message" => "webscraper.py not found in serverphp/tools."]);
}

// One search at a time (they share the progress files).
// The lock makes "is a search running?" + "start a search" one step, so two
// people pressing Run at the same moment cannot both start (the second one
// waits a second here, then sees the first search and gets the "please wait" message).
// It is released automatically when this request ends.
$startLock = @fopen($jobsDir . DIRECTORY_SEPARATOR . 'start.lock', 'c');
if ($startLock) {
    flock($startLock, LOCK_EX);
}

$state = sf_read_state($stateFile);
if ($state) {
    $elapsed = time() - (int)($state['started'] ?? 0);
    $alive   = sf_pid_alive($state['pid'] ?? 0, $isWindows);
    $files   = sf_job_files($jobsDir, (string)($state['job'] ?? ''));
    $done    = trim((string)@file_get_contents($files['out'])) !== '';
    if (!$done && $elapsed < SF_MAX_JOB_SECONDS && $alive !== false) {
        sf_out([
            "success" => false,
            "message" => "Another shop search is running (started "
                       . ($elapsed < 60 ? "just now" : (int)round($elapsed / 60) . " min ago") . "). "
                       . "Please wait for it to finish and try again.",
        ]);
    }
}

// UTF-8 for Python's output (old Python 3.6 on Linux hosting defaults to ASCII).
putenv('PYTHONIOENCODING=utf-8');

// ---------------- find a working Python ----------------
if (!function_exists('proc_open')) {
    sf_out([
        "success" => false,
        "message" => "This server does not allow PHP to run programs (proc_open is disabled). "
                   . "Ask your hosting provider to enable proc_open, or run Shop Finder on a server/VPS that allows it.",
    ]);
}

/** Run a short command, return [exitCode, output]. */
function sf_run_quick(array $cmd)
{
    $proc = @proc_open($cmd, [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, null, null, ['bypass_shell' => true]);
    if (!is_resource($proc)) {
        return [-1, ''];
    }
    fclose($pipes[0]);
    $out = stream_get_contents($pipes[1]) . stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    return [proc_close($proc), (string)$out];
}

// Python: tools/shopfinder_config.php  ->  SHOPFINDER_PYTHON env  ->  found automatically
$config = file_exists($configFile) ? (require $configFile) : [];
$configuredPython = (is_array($config) && !empty($config['python']))
    ? $config['python']
    : (getenv('SHOPFINDER_PYTHON') ?: '');

// A Windows path (C:\...\python.exe) copied to a Linux server cannot work:
// ignore it and find Python automatically, so the same files work on the PC and on cPanel.
if (!$isWindows && $configuredPython !== '' && preg_match('/^[A-Za-z]:[\\\\\/]|\.exe$/i', $configuredPython)) {
    $configuredPython = '';
}

if ($configuredPython !== '') {
    $candidates = [$configuredPython];
} elseif ($isWindows) {
    $candidates = ['python', 'py'];
} else {
    $candidates = [
        'python3', 'python',
        '/usr/bin/python3', '/usr/local/bin/python3', '/bin/python3',
        '/opt/alt/python312/bin/python3', '/opt/alt/python311/bin/python3',
        '/opt/alt/python310/bin/python3', '/opt/alt/python39/bin/python3',
    ];
}

$python = '';
$pythonMissingPackages = '';
$pythonOutput = '';
foreach ($candidates as $candidate) {
    // Same import check the script does: installed packages first, then the bundled tools/pylib folder.
    $check = 'import sys; sys.path.append(' . json_encode($toolsDir . DIRECTORY_SEPARATOR . 'pylib', JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . '); '
           . 'import requests, bs4; print(sys.version)';
    [$code, $out] = sf_run_quick([$candidate, '-c', $check]);
    if ($code === 0) {
        $python = $candidate;
        break;
    }
    if (stripos($out, 'ModuleNotFoundError') !== false || stripos($out, 'No module named') !== false) {
        $pythonMissingPackages = $pythonMissingPackages ?: $candidate;
        $pythonOutput = $out;
    } elseif (stripos($out, 'Python') !== false && $pythonOutput === '') {
        $pythonOutput = $out;
    }
}

if ($python === '') {
    if ($pythonMissingPackages !== '') {
        $pip = $isWindows
            ? "\"$pythonMissingPackages\" -m pip install requests beautifulsoup4"
            : "$pythonMissingPackages -m pip install --user requests beautifulsoup4";
        sf_out([
            "success" => false,
            "message" => "Python was found ($pythonMissingPackages) but the packages could not be loaded. "
                       . "Upload the folder serverphp/tools/pylib (it contains them), or run once on the server:  $pip",
            "details" => mb_substr($pythonOutput, -1500),
        ]);
    }
    if ($configuredPython !== '') {
        sf_out([
            "success" => false,
            "message" => "Python not found at: $configuredPython  - fix the path in serverphp/tools/shopfinder_config.php "
                       . ($isWindows ? "(run  where python  or  py -c \"import sys; print(sys.executable)\")" : "(run  which python3  on the server)")
                       . ", or delete that file to let Shop Finder find Python by itself.",
        ]);
    }
    sf_out([
        "success" => false,
        "message" => "Python 3 was not found on this server (tried: " . implode(', ', $candidates) . "). "
                   . ($isWindows
                       ? "Install Python from python.org and set its path in serverphp/tools/shopfinder_config.php."
                       : "Ask your hosting provider to enable Python 3 (cPanel: 'Setup Python App' or Terminal), "
                         . "then set its path in serverphp/tools/shopfinder_config.php."),
        "details" => mb_substr($pythonOutput, -1500),
    ]);
}

// ---------------- start in the background ----------------
sf_cleanup_old_jobs($jobsDir);

$job   = bin2hex(random_bytes(8));
$files = sf_job_files($jobsDir, $job);
@file_put_contents($files['log'], "Starting search...\n");

$args = escapeshellarg($python) . ' ' . escapeshellarg($script)
      . ' --web --query ' . escapeshellarg($query) . ($fresh ? ' --fresh' : '');

if ($isWindows) {
    // start /B = run without waiting; the inner cmd writes the result and log files.
    $inner   = $args . ' > ' . escapeshellarg($files['out']) . ' 2>> ' . escapeshellarg($files['log']);
    $command = 'start "" /B cmd /C "' . $inner . '"';
    $proc = proc_open($command, [0 => ['file', 'NUL', 'r'], 1 => ['file', 'NUL', 'w'], 2 => ['file', 'NUL', 'w']], $pipes, $toolsDir);
    $pid = 0;
    $startedOk = is_resource($proc);
    if ($startedOk) {
        proc_close($proc);
    }
} else {
    // nohup + & = keeps running after this request ends; "timeout" stops a stuck search.
    $hasTimeout = is_executable('/usr/bin/timeout') || is_executable('/bin/timeout');
    $limit   = $hasTimeout ? 'timeout ' . SF_MAX_JOB_SECONDS . ' ' : '';
    $inner   = 'cd ' . escapeshellarg($toolsDir) . ' && ' . $limit . $args
             . ' > ' . escapeshellarg($files['out']) . ' 2>> ' . escapeshellarg($files['log']);
    $command = 'nohup sh -c ' . escapeshellarg($inner) . ' > /dev/null 2>&1 & echo $!';
    $proc = proc_open($command, [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes, $toolsDir);
    $pid = 0;
    if (is_resource($proc)) {
        $pid = (int)trim((string)stream_get_contents($pipes[1]));
        fclose($pipes[1]);
        proc_close($proc);
    }
    $startedOk = $pid > 0;
}

if (!$startedOk) {
    sf_out(["success" => false, "message" => "Could not start the search in the background on this server."]);
}

@file_put_contents($stateFile, json_encode(["job" => $job, "pid" => $pid, "started" => time(), "query" => $query]));
if ($startLock) {
    flock($startLock, LOCK_UN);
    fclose($startLock);
}

sf_out([
    "success"  => true,
    "status"   => "running",
    "job"      => $job,
    "progress" => "Starting search...",
]);
