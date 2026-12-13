Reckon serve for macOS
======================

This package installs Reckon's local service on your computer. It does not
need administrator rights and does not change the system's Node.js.

Install
-------
1. Unzip the package. You should see a Reckon folder.
2. In the Reckon folder, right-click Install.command and choose Open.
   (The package is unsigned, so Gatekeeper may ask you to confirm.)
3. The installer asks for an optional workspace folder (a git repository
   you work in) and an optional API key. Leave either blank to skip it.

Reckon is installed to ~/Library/Application Support/Reckon and can start
when you log in. When it finishes, it opens the dashboard on the Setup page.

Uninstall
---------
Open the install folder, right-click Uninstall.command and choose Open. You
will be asked whether to also remove the API key and the data folder (jobs,
tokens and clients). Both questions default to no.

The API key
-----------
The key is stored in your login Keychain (service "reckon", account
RECKON_API_KEY). It is never written to a file and is never shown on the
screen.
