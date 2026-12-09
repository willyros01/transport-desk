on pressButton(buttonName, componentName, guiPid)
    set appIdentifier to "com.cuberoot.transportdesk." & componentName
    tell application "System Events"
        set targetProcess to missing value
        repeat with candidate in application processes
            if (unix id of candidate) is guiPid then
                set targetProcess to candidate
                exit repeat
            end if
        end repeat
        if targetProcess is missing value then error "No graphical process for " & componentName & " with PID " & guiPid
        set actualId to bundle identifier of targetProcess
        log "Target: " & (name of targetProcess) & ", PID " & guiPid & ", bundle " & actualId & ", expected " & appIdentifier
        if actualId is not appIdentifier then error "Wrong application for " & componentName
        set frontmost of targetProcess to true
        if componentName is "client" then
            delay 1
            key code 125 using {command down}
        end if
        repeat 30 times
            set windowsAvailable to windows of targetProcess
            if (count of windowsAvailable) > 0 then
                set uiElements to entire contents of item 1 of windowsAvailable
                repeat with uiElement in uiElements
                    try
                        set elementName to name of uiElement
                        if role of uiElement is "AXButton" and elementName is not missing value and elementName starts with buttonName then
                            log "Found " & elementName & ", accessibility enabled: " & (enabled of uiElement)
                            if componentName is not "client" and not (enabled of uiElement) then error "Wait for enabled server control"
                            try
                                set value of attribute "AXFocused" of uiElement to true
                            end try
                            try
                                perform action "AXScrollToVisible" of uiElement
                            end try
                            if componentName is "client" then
                                set xy to position of uiElement
                                set dimensions to size of uiElement
                                set x to ((item 1 of xy) + (item 1 of dimensions) / 2) as integer
                                set y to ((item 2 of xy) + (item 2 of dimensions) / 2) as integer
                                log buttonName & " coordinates " & x & ", " & y
                                my clickClientAt(x, y)
                            else
                                perform action "AXPress" of uiElement
                            end if
                            return
                        end if
                    end try
                end repeat
            end if
            delay 1
        end repeat
    end tell
    error "Enabled native button not found: " & buttonName
end pressButton

on run argv
    my pressButton(item 1 of argv, item 2 of argv, (item 3 of argv) as integer)
end run

on clickClientAt(x, y)
    set mouseScript to system attribute "TD_NATIVE_MOUSE_SCRIPT"
    do shell script "/usr/bin/swift " & quoted form of mouseScript & " " & x & " " & y
end clickClientAt
