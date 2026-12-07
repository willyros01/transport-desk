$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
py -3.12 -m venv .venv
if ($LASTEXITCODE -ne 0) { throw 'Python 3.12 or later is required' }
& .venv/Scripts/python.exe -m pip install --no-index --find-links rfc-wheels --require-hashes -r rfc-wheels/requirements.txt
if ($LASTEXITCODE -ne 0) { throw 'RFC runtime install failed' }
& .venv/Scripts/python.exe start_lab.py @args
