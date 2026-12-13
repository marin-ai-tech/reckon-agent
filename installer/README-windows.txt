Reckon serve for Windows
========================

This package installs Reckon's local service on your computer. It does not
need administrator rights and does not change the system's Node.js.

Install
-------
1. Unzip the package. You should see a Reckon folder.
2. Open the Reckon folder and double-click Install.cmd.
3. If Windows SmartScreen appears, click "More info", then "Run anyway".
4. The installer asks for an optional workspace folder (a git repository
   you work in) and an optional API key. Leave either blank to skip it.

Reckon is installed to %LOCALAPPDATA%\Programs\Reckon and can start when
you sign in. When it finishes, it opens the dashboard on the Setup page.

Uninstall
---------
Open the install folder and double-click Uninstall.cmd. You will be asked
whether to also remove the API key and the data folder (jobs, tokens and
clients). Both questions default to no.

The API key
-----------
The key is stored as the user environment variable RECKON_API_KEY. It is
never written to a file and is never shown on the screen.
