package main

import "imageworkbench/internal/core"

// The hosted edition shows no address of the provider's lines anywhere
// (internal/core/hosted_edition.go). The page gets the program's records only
// through the bound methods, so the rule stands here: an answer that is a record
// goes through shown, and the text of a refused call through pageError (main.go
// sets it as the window's ErrorFormatter). app_hosted_test.go holds every bound
// method to it.

// shown serves a bound method's answer to the page.
func shown[T any](a *App, v T) T { return core.OnPage(a.service, v) }

// pageError is the text of a refused call as the page gets it.
func (a *App) pageError(e error) any { return a.service.OnPageText(e.Error()) }
